import * as Sentry from "@sentry/nextjs";
import { CitationStreamFilter, resolveSources } from "./ai/citation.service";
import {
  getHistoryBeforeLatestUser,
  getLatestUserQuestion,
} from "./ai/conversation";
import {
  NO_EVIDENCE_FALLBACK,
  generateGroundedStream,
  routeQuestionModel,
} from "./ai/generation.service";
import { rewriteQuery } from "./ai/query-rewriter.service";
import { retrieveRelevantChunks } from "./ai/retrieval.service";
import { getStructuredDataContext } from "./ai/structured-data.service";
import { createConversationToken } from "./ai/conversation-token";
import type {
  ChatMessageInput,
  EvidenceItem,
  MickeyResponse,
} from "./ai/types";
import type { RetrievedChunk } from "./ai/types";

export type { ChatMessageInput, MickeyResponse };

function ndjsonEvent(event: Record<string, unknown>): string {
  return `${JSON.stringify(event)}\n`;
}

function createFallbackResponse(
  answer: string,
  context?: { messages: ChatMessageInput[]; userId: string }
): Response {
  const encoder = new TextEncoder();
  let body = ndjsonEvent({ type: "delta", text: answer });

  if (context) {
    const historyToken = createConversationToken(
      [...context.messages, { role: "assistant", content: answer }],
      context.userId
    );
    body += ndjsonEvent({ type: "state", historyToken });
  }

  body += ndjsonEvent({ type: "sources", sources: [] });

  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Routed-Tier": "fallback",
      "X-Routed-Model": "none",
    },
  });
}

function buildEvidenceFromChunks(chunks: RetrievedChunk[]): EvidenceItem[] {
  return chunks.map((chunk, index) => ({
    ref: `S${index + 1}`,
    source: {
      documentId: chunk.documentId ?? `legacy:${chunk.sourceFile}`,
      title: chunk.docTitle,
      section: chunk.section,
      page: chunk.pageNumber ?? undefined,
    },
    text: chunk.content,
  }));
}

export async function processChatStream({
  messages,
  userId,
}: {
  messages: ChatMessageInput[];
  userId: string;
}): Promise<Response> {
  const question = getLatestUserQuestion(messages);
  if (!question) {
    return createFallbackResponse(
      "Please ask a question about the Shackles Symposium and I will help using the available sources."
    );
  }

  let retrievalQuery = question;
  try {
    retrievalQuery = await rewriteQuery(messages);
  } catch (error) {
    console.warn("[Chat] Query rewrite failed, using latest question:", error);
  }

  const [retrievalResult, structuredResult] = await Promise.allSettled([
    retrieveRelevantChunks({ query: retrievalQuery }),
    getStructuredDataContext(retrievalQuery),
  ]);

  let chunks: RetrievedChunk[] = [];
  if (retrievalResult.status === "fulfilled") {
    chunks = retrievalResult.value;
  } else {
    console.error("[Chat] Knowledge retrieval failed:", retrievalResult.reason);
    Sentry.captureException(retrievalResult.reason, {
      tags: { component: "rag-retrieval" },
    });
  }

  const structured =
    structuredResult.status === "fulfilled"
      ? structuredResult.value
      : { evidence: [], notes: ["Live event data is currently unavailable."] };
  if (structuredResult.status === "rejected") {
    console.error("[Chat] Structured data lookup failed:", structuredResult.reason);
    Sentry.captureException(structuredResult.reason, {
      tags: { component: "rag-structured-data" },
    });
  }

  const evidence = buildEvidenceFromChunks(chunks);
  structured.evidence.forEach((item) => {
    evidence.push({
      ref: `S${evidence.length + 1}`,
      source: item.source,
      text: item.text,
    });
  });

  if (evidence.length === 0) {
    const answer =
      structured.notes.length > 0
        ? `I cannot confirm that from the available data. ${structured.notes.join(" ")}`
        : NO_EVIDENCE_FALLBACK;
    return createFallbackResponse(answer, { messages, userId });
  }

  const route = await routeQuestionModel(retrievalQuery);
  console.log(
    `[Chat Router] tier=${route.tier} confidence=${route.confidence.toFixed(2)} model=${route.selectedModel}`
  );

  const history = getHistoryBeforeLatestUser(messages);
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const citationFilter = new CitationStreamFilter();
      let answerText = "";
      try {
        for await (const delta of generateGroundedStream({
          question,
          standaloneQuery: retrievalQuery,
          evidence,
          notes: structured.notes,
          history,
          model: route.selectedModel,
        })) {
          const visible = citationFilter.push(delta);
          if (visible) {
            answerText += visible;
            controller.enqueue(
              encoder.encode(ndjsonEvent({ type: "delta", text: visible }))
            );
          }
        }

        const tail = citationFilter.flush();
        if (tail) {
          answerText += tail;
          controller.enqueue(
            encoder.encode(ndjsonEvent({ type: "delta", text: tail }))
          );
        }

        const historyToken = createConversationToken(
          [...messages, { role: "assistant", content: answerText }],
          userId
        );
        controller.enqueue(
          encoder.encode(ndjsonEvent({ type: "state", historyToken }))
        );

        const sources = resolveSources(evidence, citationFilter.getCitedRefs());
        controller.enqueue(
          encoder.encode(ndjsonEvent({ type: "sources", sources }))
        );
        controller.close();
      } catch (error) {
        console.error("[Chat] Generation error:", error);
        Sentry.captureException(error, {
          tags: { component: "rag-generation" },
        });
        controller.enqueue(
          encoder.encode(
            ndjsonEvent({
              type: "error",
              message:
                "I ran into a problem generating a response. Please try again.",
            })
          )
        );
        controller.close();
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Routed-Tier": route.tier,
      "X-Routed-Model": route.selectedModel,
    },
  });
}
