import { getRagPool, toVectorLiteral } from "@/lib/pg";
import type { RetrievedChunk } from "@/server/services/ai/types";

export interface KnowledgeChunkInsert {
  section: string;
  pageNumber: number | null;
  chunkIndex: number;
  content: string;
  embedding: number[];
  metadata: Record<string, unknown>;
}

export interface KnowledgeDocumentInput {
  id: string;
  title: string;
  sourcePath: string;
  sourceType: string;
  eventSlug: string | null;
  contentHash: string;
}

export interface StoredDocumentState {
  id: string;
  sourcePath: string;
  contentHash: string;
  status: "active" | "inactive";
  version: number;
}

export interface KnowledgeIngestionRepository {
  getDocumentState(id: string): Promise<StoredDocumentState | null>;
  listActiveDocumentIds(): Promise<string[]>;
  replaceDocument(input: {
    document: KnowledgeDocumentInput;
    chunks: KnowledgeChunkInsert[];
  }): Promise<void>;
  deactivateDocument(id: string): Promise<void>;
}

interface RetrievedChunkRow {
  id: number;
  document_id: string | null;
  event_slug: string;
  source_file: string;
  doc_title: string;
  section: string;
  page_number: number | null;
  chunk_index: number | null;
  content: string;
  metadata: Record<string, unknown> | null;
  similarity: number | string;
}

export async function searchKnowledgeChunks(input: {
  embedding: number[];
  limit: number;
  eventSlugs?: string[];
}): Promise<RetrievedChunk[]> {
  const vector = toVectorLiteral(input.embedding);
  const eventSlugs =
    input.eventSlugs && input.eventSlugs.length > 0 ? input.eventSlugs : null;

  const result = await getRagPool().query<RetrievedChunkRow>(
    `SELECT rc.id,
            rc.document_id,
            rc.event_slug,
            rc.source_file,
            rc.doc_title,
            rc.section,
            rc.page_number,
            rc.chunk_index,
            rc.content,
            rc.metadata,
            1 - (rc.embedding <=> $1::vector) AS similarity
       FROM rule_chunks rc
       LEFT JOIN knowledge_documents kd ON kd.id = rc.document_id
      WHERE (rc.document_id IS NULL OR kd.status = 'active')
        AND (
          $2::text[] IS NULL
          OR rc.event_slug = ANY($2::text[])
          OR rc.event_slug = 'general'
        )
      ORDER BY rc.embedding <=> $1::vector
      LIMIT $3`,
    [vector, eventSlugs, input.limit]
  );

  return result.rows.map((row) => ({
    chunkId: row.id,
    documentId: row.document_id,
    eventSlug: row.event_slug,
    sourceFile: row.source_file,
    docTitle: row.doc_title,
    section: row.section,
    pageNumber: row.page_number,
    chunkIndex: row.chunk_index,
    content: row.content,
    metadata: row.metadata ?? {},
    similarity: Number(row.similarity),
  }));
}

export const knowledgeRepository: KnowledgeIngestionRepository = {
  async getDocumentState(id) {
    const result = await getRagPool().query<{
      id: string;
      source_path: string;
      content_hash: string;
      status: "active" | "inactive";
      version: number;
    }>(
      `SELECT id, source_path, content_hash, status, version
         FROM knowledge_documents
        WHERE id = $1`,
      [id]
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      sourcePath: row.source_path,
      contentHash: row.content_hash,
      status: row.status,
      version: row.version,
    };
  },

  async listActiveDocumentIds() {
    const result = await getRagPool().query<{ id: string }>(
      `SELECT id FROM knowledge_documents WHERE status = 'active'`
    );
    return result.rows.map((row) => row.id);
  },

  async replaceDocument({ document, chunks }) {
    const eventSlug = document.eventSlug ?? "general";
    const client = await getRagPool().connect();

    try {
      await client.query("BEGIN");

      await client.query(
        `INSERT INTO knowledge_documents
           (id, title, source_path, source_type, event_slug, content_hash, version, status)
         VALUES ($1, $2, $3, $4, $5, $6, 1, 'active')
         ON CONFLICT (id) DO UPDATE SET
           title = EXCLUDED.title,
           source_path = EXCLUDED.source_path,
           source_type = EXCLUDED.source_type,
           event_slug = EXCLUDED.event_slug,
           content_hash = EXCLUDED.content_hash,
           version = knowledge_documents.version + 1,
           status = 'active',
           updated_at = NOW()`,
        [
          document.id,
          document.title,
          document.sourcePath,
          document.sourceType,
          document.eventSlug,
          document.contentHash,
        ]
      );

      if (document.eventSlug) {
        await client.query(
          `DELETE FROM rule_chunks
            WHERE document_id = $1
               OR (document_id IS NULL AND event_slug = $2)`,
          [document.id, document.eventSlug]
        );
      } else {
        await client.query(`DELETE FROM rule_chunks WHERE document_id = $1`, [
          document.id,
        ]);
      }

      const payload = chunks.map((chunk) => ({
        section: chunk.section,
        page_number: chunk.pageNumber,
        chunk_index: chunk.chunkIndex,
        content: chunk.content,
        embedding: toVectorLiteral(chunk.embedding),
        metadata: chunk.metadata,
      }));

      await client.query(
        `INSERT INTO rule_chunks
           (document_id, event_slug, source_file, doc_title, section,
            page_number, chunk_index, content, embedding, metadata)
         SELECT $1, $2, $3, $4,
                x.section, x.page_number, x.chunk_index, x.content,
                (x.embedding)::vector, COALESCE(x.metadata, '{}'::jsonb)
           FROM jsonb_to_recordset($5::jsonb) AS x(
             section text,
             page_number integer,
             chunk_index integer,
             content text,
             embedding text,
             metadata jsonb
           )`,
        [
          document.id,
          eventSlug,
          document.sourcePath,
          document.title,
          JSON.stringify(payload),
        ]
      );

      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  },

  async deactivateDocument(id) {
    const client = await getRagPool().connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `UPDATE knowledge_documents
            SET status = 'inactive', updated_at = NOW()
          WHERE id = $1`,
        [id]
      );
      await client.query(
        `DELETE FROM rule_chunks
          WHERE document_id = $1
             OR (
               document_id IS NULL
               AND event_slug IS NOT NULL
               AND event_slug = (
                 SELECT event_slug FROM knowledge_documents WHERE id = $1
               )
             )`,
        [id]
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  },
};
