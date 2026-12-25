import { pathToFileURL } from "node:url";
import { access, readFile } from "node:fs/promises";
import { EMBEDDING_DIMENSIONS } from "@/server/services/ai/gemini";
import { CHUNK_CONFIG, chunkDocument, estimateTokens } from "./chunker";
import { extractDocument } from "./extractors";
import {
  loadManifest,
  resolveKnowledgePath,
  type KnowledgeManifest,
  type ManifestDocument,
} from "./manifest";
import type { Chunk, ExtractedDocument } from "./types";

export interface ValidationSummary {
  documents: number;
  enabled: number;
  pages: number;
  chunks: number;
}

export function validateExtractedDocument(
  doc: ManifestDocument,
  extracted: ExtractedDocument
): void {
  if (!Array.isArray(extracted.sections) || extracted.sections.length === 0) {
    throw new Error(`${doc.id}: extractor produced no sections`);
  }
  if (doc.format === "pdf" && extracted.pageCount < 1) {
    throw new Error(`${doc.id}: PDF extractor produced no pages`);
  }
  const totalChars = extracted.sections.reduce(
    (sum, section) => sum + section.text.trim().length,
    0
  );
  if (totalChars < 20) {
    throw new Error(`${doc.id}: extracted text is too short (${totalChars} chars)`);
  }
  for (const section of extracted.sections) {
    if (!section.section.trim()) {
      throw new Error(`${doc.id}: extracted section has no heading`);
    }
    if (
      doc.format === "pdf" &&
      (section.pageNumber === undefined ||
        section.pageNumber < 1 ||
        section.pageNumber > extracted.pageCount)
    ) {
      throw new Error(
        `${doc.id}: invalid page number ${String(section.pageNumber)}`
      );
    }
  }
}

export function validateChunks(doc: ManifestDocument, chunks: Chunk[]): void {
  if (chunks.length === 0) {
    throw new Error(`${doc.id}: chunker produced no chunks`);
  }
  chunks.forEach((chunk, index) => {
    if (chunk.chunkIndex !== index) {
      throw new Error(
        `${doc.id}: expected chunk index ${index}, received ${chunk.chunkIndex}`
      );
    }
    if (!chunk.content.trim()) {
      throw new Error(`${doc.id}: chunk ${index} is empty`);
    }
    if (!chunk.section.trim()) {
      throw new Error(`${doc.id}: chunk ${index} has no section`);
    }
    const tokens = estimateTokens(chunk.content);
    if (tokens > CHUNK_CONFIG.maxTokens) {
      throw new Error(
        `${doc.id}: chunk ${index} exceeds max size (${tokens} > ${CHUNK_CONFIG.maxTokens} tokens)`
      );
    }
  });
}

export function validateEmbeddings(
  doc: ManifestDocument,
  embeddings: number[][],
  expectedCount: number
): void {
  if (embeddings.length !== expectedCount) {
    throw new Error(
      `${doc.id}: expected ${expectedCount} embeddings, received ${embeddings.length}`
    );
  }
  embeddings.forEach((embedding, index) => {
    if (embedding.length !== EMBEDDING_DIMENSIONS) {
      throw new Error(
        `${doc.id}: embedding ${index} has ${embedding.length} dimensions, expected ${EMBEDDING_DIMENSIONS}`
      );
    }
    if (!embedding.every((value) => Number.isFinite(value))) {
      throw new Error(`${doc.id}: embedding ${index} contains non-finite values`);
    }
  });
}

export async function validateKnowledgeBase(
  manifest: KnowledgeManifest
): Promise<ValidationSummary> {
  const summary: ValidationSummary = {
    documents: manifest.documents.length,
    enabled: 0,
    pages: 0,
    chunks: 0,
  };

  for (const doc of manifest.documents) {
    if (!doc.enabled) continue;
    summary.enabled += 1;
    const filePath = resolveKnowledgePath(doc);
    await access(filePath);
    const bytes = await readFile(filePath);
    const extracted = await extractDocument(doc, bytes);
    validateExtractedDocument(doc, extracted);
    const chunks = chunkDocument(extracted);
    validateChunks(doc, chunks);
    summary.pages += extracted.pageCount;
    summary.chunks += chunks.length;
    console.log(
      `[validate] ${doc.id}: OK (${extracted.pageCount} pages, ${chunks.length} chunks)`
    );
  }

  return summary;
}

async function main() {
  const manifest = await loadManifest();
  const summary = await validateKnowledgeBase(manifest);
  console.log(
    `[validate] ${summary.enabled}/${summary.documents} documents enabled, ${summary.pages} pages, ${summary.chunks} chunks`
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error) => {
    console.error("[validate] failed:", error);
    process.exitCode = 1;
  });
}
