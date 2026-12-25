import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import {
  knowledgeRepository,
  type KnowledgeIngestionRepository,
} from "@/server/repositories/knowledge.repository";
import { chunkDocument, estimateTokens } from "./chunker";
import { embedChunks } from "./embedder";
import { extractDocument } from "./extractors";
import {
  loadManifest,
  parseManifest,
  resolveKnowledgePath,
  type KnowledgeManifest,
  type ManifestDocument,
} from "./manifest";
import type { Chunk, ExtractedDocument } from "./types";
import {
  validateChunks,
  validateEmbeddings,
  validateExtractedDocument,
} from "./validate";

export interface IngestionDeps {
  repository: KnowledgeIngestionRepository;
  readFile: (filePath: string) => Promise<Uint8Array>;
  extractDocument: (
    doc: ManifestDocument,
    bytes: Uint8Array
  ) => Promise<ExtractedDocument>;
  embedChunks: (
    doc: ManifestDocument,
    chunks: Chunk[]
  ) => Promise<number[][]>;
}

export interface IngestionOptions {
  dryRun?: boolean;
  only?: string;
}

export interface IngestionEntry {
  documentId: string;
  status: "ingested" | "skipped" | "dry-run" | "deactivated" | "failed";
  pages?: number;
  chunks?: number;
  tokens?: number;
  error?: string;
}

export interface IngestionReport {
  entries: IngestionEntry[];
  failures: number;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function runIngestion(
  rawManifest: KnowledgeManifest,
  deps: IngestionDeps,
  options: IngestionOptions = {}
): Promise<IngestionReport> {
  const manifest = parseManifest(rawManifest);
  const entries: IngestionEntry[] = [];
  const enabledDocuments = manifest.documents.filter((doc) => doc.enabled);

  for (const doc of enabledDocuments) {
    if (options.only && doc.id !== options.only) continue;

    try {
      const filePath = resolveKnowledgePath(doc);
      const bytes = await deps.readFile(filePath);
      const contentHash = sha256(bytes);
      const state = await deps.repository.getDocumentState(doc.id);

      if (
        state &&
        state.status === "active" &&
        state.contentHash === contentHash &&
        state.sourcePath === doc.path
      ) {
        console.log(`[ingest] ${doc.id}: unchanged, skipping embedding`);
        entries.push({ documentId: doc.id, status: "skipped" });
        continue;
      }

      const extracted = await deps.extractDocument(doc, bytes);
      validateExtractedDocument(doc, extracted);
      const chunks = chunkDocument(extracted);
      validateChunks(doc, chunks);
      const tokens = chunks.reduce(
        (sum, chunk) => sum + estimateTokens(chunk.content),
        0
      );

      if (options.dryRun) {
        console.log(
          `[ingest] ${doc.id}: dry-run (${extracted.pageCount} pages, ${chunks.length} chunks, ~${tokens} tokens)`
        );
        entries.push({
          documentId: doc.id,
          status: "dry-run",
          pages: extracted.pageCount,
          chunks: chunks.length,
          tokens,
        });
        continue;
      }

      const embeddings = await deps.embedChunks(doc, chunks);
      validateEmbeddings(doc, embeddings, chunks.length);

      await deps.repository.replaceDocument({
        document: {
          id: doc.id,
          title: doc.title,
          sourcePath: doc.path,
          sourceType: doc.format,
          eventSlug: doc.eventSlug,
          contentHash,
        },
        chunks: chunks.map((chunk, index) => ({
          section: chunk.section,
          pageNumber: chunk.pageNumber ?? null,
          chunkIndex: chunk.chunkIndex,
          content: chunk.content,
          embedding: embeddings[index],
          metadata: {
            charCount: chunk.content.length,
            tokenEstimate: estimateTokens(chunk.content),
            eventName: doc.eventName ?? null,
          },
        })),
      });

      console.log(
        `[ingest] ${doc.id}: ingested ${chunks.length} chunks (~${tokens} tokens)`
      );
      entries.push({
        documentId: doc.id,
        status: "ingested",
        pages: extracted.pageCount,
        chunks: chunks.length,
        tokens,
      });
    } catch (error) {
      console.error(`[ingest] ${doc.id}: failed:`, error);
      entries.push({
        documentId: doc.id,
        status: "failed",
        error: errorMessage(error),
      });
    }
  }

  if (!options.dryRun && !options.only) {
    try {
      const activeIds = await deps.repository.listActiveDocumentIds();
      const enabledIds = new Set(enabledDocuments.map((doc) => doc.id));
      for (const activeId of activeIds) {
        if (enabledIds.has(activeId)) continue;
        try {
          await deps.repository.deactivateDocument(activeId);
          console.log(`[ingest] ${activeId}: deactivated and chunks removed`);
          entries.push({ documentId: activeId, status: "deactivated" });
        } catch (error) {
          console.error(`[ingest] ${activeId}: deactivation failed:`, error);
          entries.push({
            documentId: activeId,
            status: "failed",
            error: errorMessage(error),
          });
        }
      }
    } catch (error) {
      console.error("[ingest] failed to list active documents:", error);
      entries.push({
        documentId: "*",
        status: "failed",
        error: errorMessage(error),
      });
    }
  }

  const failures = entries.filter((entry) => entry.status === "failed").length;
  const ingested = entries.filter((entry) => entry.status === "ingested").length;
  const skipped = entries.filter((entry) => entry.status === "skipped").length;
  const deactivated = entries.filter(
    (entry) => entry.status === "deactivated"
  ).length;

  console.log(
    `[ingest] summary: ingested=${ingested} skipped=${skipped} deactivated=${deactivated} failed=${failures}`
  );

  return { entries, failures };
}

function parseArgs(argv: string[]): IngestionOptions {
  const options: IngestionOptions = {};
  for (const arg of argv) {
    if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg.startsWith("--only=")) {
      options.only = arg.slice("--only=".length);
    }
  }
  return options;
}

async function main() {
  const { loadEnvConfig } = await import("@next/env");
  loadEnvConfig(process.cwd());

  const options = parseArgs(process.argv.slice(2));
  const manifest = await loadManifest();
  const report = await runIngestion(
    manifest,
    {
      repository: knowledgeRepository,
      readFile: (filePath) => readFile(filePath),
      extractDocument,
      embedChunks,
    },
    options
  );

  if (report.failures > 0) {
    process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main()
    .catch((error) => {
      console.error("[ingest] fatal:", error);
      process.exitCode = 1;
    })
    .finally(async () => {
      try {
        const { getRagPool } = await import("@/lib/pg");
        await getRagPool().end();
      } catch {
        // Pool was never created (e.g. validation failed before DB access).
      }
    });
}
