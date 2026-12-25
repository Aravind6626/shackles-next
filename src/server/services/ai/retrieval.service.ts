import { searchKnowledgeChunks } from "@/server/repositories/knowledge.repository";
import { embedQuery } from "./embedding.service";
import type { RetrievedChunk } from "./types";

export const DEFAULT_RETRIEVAL_TOP_K = 4;

export function getRetrievalTopK(): number {
  const raw = process.env.RAG_TOP_K;
  if (!raw) return DEFAULT_RETRIEVAL_TOP_K;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 20) {
    return DEFAULT_RETRIEVAL_TOP_K;
  }
  return parsed;
}

export function getMinimumSimilarity(): number | null {
  const raw = process.env.RAG_MIN_SIMILARITY;
  if (!raw) return null;
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed)) return null;
  return parsed;
}

export async function retrieveRelevantChunks(input: {
  query: string;
  topK?: number;
  eventSlugs?: string[];
}): Promise<RetrievedChunk[]> {
  const queryVector = await embedQuery(input.query);
  const candidates = await searchKnowledgeChunks({
    embedding: queryVector,
    limit: input.topK ?? getRetrievalTopK(),
    eventSlugs: input.eventSlugs,
  });

  const minSimilarity = getMinimumSimilarity();
  if (minSimilarity === null) return candidates;
  return candidates.filter((chunk) => chunk.similarity >= minSimilarity);
}
