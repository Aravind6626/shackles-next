-- Standalone idempotent setup script for RAG vector storage.
-- Kept outside prisma/migrations/ so `prisma migrate diff` drift checks pass
-- cleanly against prisma/schema.prisma.
-- Run against PostgreSQL 16 with pgvector installed:
--   psql "$DIRECT_DATABASE_URL" -f prisma/sql/rag_init.sql

CREATE EXTENSION IF NOT EXISTS vector;

-- Document registry. One row per source file listed in knowledge/manifest.json.
CREATE TABLE IF NOT EXISTS knowledge_documents (
  id           TEXT PRIMARY KEY,
  title        TEXT NOT NULL,
  source_path  TEXT NOT NULL UNIQUE,
  source_type  TEXT NOT NULL CHECK (source_type IN ('pdf', 'markdown', 'json')),
  event_slug   TEXT,
  content_hash TEXT NOT NULL,
  version      INTEGER NOT NULL DEFAULT 1,
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS rule_chunks (
  id          BIGSERIAL PRIMARY KEY,
  event_slug  TEXT NOT NULL,
  source_file TEXT NOT NULL,
  doc_title   TEXT NOT NULL,
  section     TEXT NOT NULL,
  content     TEXT NOT NULL,
  embedding   vector(768) NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Additive v2 columns. Existing legacy rows keep NULL document_id and remain
-- searchable until the document is re-ingested by scripts/rag/ingest.ts.
ALTER TABLE rule_chunks
  ADD COLUMN IF NOT EXISTS document_id TEXT REFERENCES knowledge_documents(id) ON DELETE CASCADE;
ALTER TABLE rule_chunks
  ADD COLUMN IF NOT EXISTS page_number INTEGER;
ALTER TABLE rule_chunks
  ADD COLUMN IF NOT EXISTS chunk_index INTEGER;
ALTER TABLE rule_chunks
  ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS rule_chunks_embedding_idx
  ON rule_chunks
  USING hnsw (embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS rule_chunks_document_id_idx
  ON rule_chunks (document_id);

CREATE INDEX IF NOT EXISTS rule_chunks_event_slug_idx
  ON rule_chunks (event_slug);

CREATE INDEX IF NOT EXISTS rule_chunks_document_chunk_idx
  ON rule_chunks (document_id, chunk_index);

CREATE INDEX IF NOT EXISTS knowledge_documents_status_idx
  ON knowledge_documents (status);
