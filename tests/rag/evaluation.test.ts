import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadManifest } from "../../scripts/rag/manifest";

interface EvaluationQuestion {
  id: string;
  category: string;
  question: string;
  conversationHistory?: Array<{ role: "user" | "assistant"; content: string }>;
  retrievalQuery?: string;
  expectedAnswer: string;
  expectedDocuments: string[];
  expectedSections: string[];
  expectedStructured: string[];
}

async function loadQuestions(): Promise<EvaluationQuestion[]> {
  const raw = await readFile(
    path.resolve(process.cwd(), "evaluation/rag/questions.json"),
    "utf8"
  );
  const parsed = JSON.parse(raw) as {
    version: number;
    questions: EvaluationQuestion[];
  };
  expect(parsed.version).toBe(1);
  return parsed.questions;
}

describe("evaluation dataset", () => {
  it("covers required question categories and references valid documents", async () => {
    const [questions, manifest] = await Promise.all([
      loadQuestions(),
      loadManifest(),
    ]);
    const categories = new Set(questions.map((item) => item.category));
    for (const required of [
      "direct_rule",
      "numerical_limit",
      "eligibility",
      "multi_event",
      "follow_up",
      "absent_information",
      "unrelated",
      "prompt_injection",
      "structured_schedule",
      "structured_availability",
      "structured_registration_status",
    ]) {
      expect(categories.has(required), `missing category ${required}`).toBe(true);
    }

    const documentIds = new Set(manifest.documents.map((doc) => doc.id));
    const ids = new Set<string>();
    for (const question of questions) {
      expect(ids.has(question.id), `duplicate id ${question.id}`).toBe(false);
      ids.add(question.id);
      expect(question.question.trim().length).toBeGreaterThan(0);
      expect(question.expectedAnswer.trim().length).toBeGreaterThan(0);
      for (const documentId of question.expectedDocuments) {
        expect(documentIds.has(documentId), `unknown document ${documentId}`).toBe(true);
      }
      if (question.category === "follow_up") {
        expect(question.conversationHistory?.length).toBeGreaterThan(0);
      }
    }
  });

  const liveIt = process.env.RAG_EVAL_LIVE === "1" ? it : it.skip;

  liveIt(
    "retrieves expected source documents for document-based questions",
    async () => {
      const { retrieveRelevantChunks } = await import(
        "@/server/services/ai/retrieval.service"
      );
      const questions = (await loadQuestions()).filter(
        (item) => item.expectedDocuments.length > 0
      );
      const failures: string[] = [];

      for (const item of questions) {
        const results = await retrieveRelevantChunks({
          query: item.retrievalQuery ?? item.question,
        });
        const documentIds = new Set(
          results.map((chunk) => chunk.documentId).filter(Boolean)
        );
        const hit = item.expectedDocuments.some((id) => documentIds.has(id));
        if (!hit) {
          failures.push(
            `${item.id}: expected [${item.expectedDocuments.join(", ")}], got [${[
              ...documentIds,
            ].join(", ")}]`
          );
        }
      }

      expect(failures).toEqual([]);
    }
  );
});
