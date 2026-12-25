import { readFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";

const { Client } = pg;

async function main() {
  const connectionString = process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("Missing DIRECT_DATABASE_URL or DATABASE_URL");
  }

  const sqlPath = path.resolve(process.cwd(), "prisma", "sql", "rag_init.sql");
  const sql = await readFile(sqlPath, "utf8");

  const client = new Client({ connectionString });
  await client.connect();
  try {
    // rag_init.sql is idempotent; running it inside a transaction ensures a
    // partial schema change is never left behind on failure.
    await client.query("BEGIN");
    await client.query(sql);
    await client.query("COMMIT");
    console.log("[rag:init] RAG schema is up to date.");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error("[rag:init] Failed to initialize RAG schema:", error);
  process.exit(1);
});
