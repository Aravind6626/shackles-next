-- Standalone idempotent setup script for RAG vector storage.
-- Kept outside prisma/migrations/ so `prisma migrate diff` drift checks pass
-- cleanly against prisma/schema.prisma.
-- Run against PostgreSQL 16 with pgvector installed:
--   psql "$DATABASE_URL" -f prisma/sql/rag_init.sql

CREATE EXTENSION IF NOT EXISTS vector;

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

CREATE INDEX IF NOT EXISTS rule_chunks_embedding_idx
  ON rule_chunks
  USING hnsw (embedding vector_cosine_ops);
