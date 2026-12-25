import { embedDocuments } from "@/server/services/ai/embedding.service";
import type { ManifestDocument } from "./manifest";
import type { Chunk } from "./types";

export function buildEmbeddingText(
  chunk: Chunk,
  doc: Pick<ManifestDocument, "title" | "eventName" | "eventSlug">
): string {
  const eventLabel =
    doc.eventName ?? doc.eventSlug ?? doc.title;
  const header = `${doc.title} | Event: ${eventLabel} | Section: ${chunk.section}`;
  return `${header}\n${chunk.content}`;
}

export async function embedChunks(
  doc: Pick<ManifestDocument, "title" | "eventName" | "eventSlug">,
  chunks: Chunk[]
): Promise<number[][]> {
  const texts = chunks.map((chunk) => buildEmbeddingText(chunk, doc));
  return embedDocuments(texts);
}
