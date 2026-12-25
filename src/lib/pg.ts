import pg from "pg";

const { Pool } = pg;

declare global {
  var __shacklesRagPool: pg.Pool | undefined;
}

/**
 * Shared pg pool for RAG vector storage (pgvector), kept separate from Prisma
 * because Prisma does not model the vector column. Reused across Next.js dev
 * hot reloads and bounded for serverless environments.
 */
export function getRagPool(): pg.Pool {
  if (globalThis.__shacklesRagPool) return globalThis.__shacklesRagPool;

  const dbUrl = process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL;
  if (!dbUrl) {
    throw new Error("Missing DATABASE_URL or DIRECT_DATABASE_URL for RAG storage");
  }

  const pool = new Pool({
    connectionString: dbUrl,
    max: Number(process.env.RAG_PG_POOL_MAX || 5),
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
  });
  pool.on("error", (err) => {
    console.error("[RAG Pool] Unexpected idle client error:", err);
  });

  globalThis.__shacklesRagPool = pool;
  return pool;
}

export function toVectorLiteral(values: number[]): string {
  return `[${values.join(",")}]`;
}
