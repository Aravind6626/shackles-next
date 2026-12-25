import { execFileSync } from "node:child_process";

/**
 * Vercel build hook: apply database migrations and the idempotent RAG schema
 * during production builds only. Preview and development deployments must not
 * mutate the production database.
 */
const vercelEnv = process.env.VERCEL_ENV;

if (vercelEnv && vercelEnv !== "production") {
  console.log(`[deploy] Skipping database setup for Vercel environment "${vercelEnv}".`);
  process.exit(0);
}

if (!process.env.DIRECT_DATABASE_URL && !process.env.DATABASE_URL) {
  if (vercelEnv === "production") {
    console.error(
      "[deploy] Missing DIRECT_DATABASE_URL/DATABASE_URL for production database setup."
    );
    process.exit(1);
  }
  console.log("[deploy] Skipping database setup: no database connection configured.");
  process.exit(0);
}

const npx = process.platform === "win32" ? "npx.cmd" : "npx";

execFileSync(npx, ["prisma", "migrate", "deploy"], {
  stdio: "inherit",
  env: process.env,
});

execFileSync(npx, ["tsx", "scripts/rag/init-schema.ts"], {
  stdio: "inherit",
  env: process.env,
});

console.log("[deploy] Database migrations and RAG schema are up to date.");
