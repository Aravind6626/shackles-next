import { Prisma, PrismaClient } from "@prisma/client";

const devLogTargets: Prisma.LogDefinition[] = [
  { level: "query", emit: "event" },
  { level: "warn", emit: "stdout" },
  { level: "error", emit: "stdout" },
];

const prodLogTargets: Prisma.LogDefinition[] = [
  { level: "warn", emit: "stdout" },
  { level: "error", emit: "stdout" },
];

function createPrismaClient() {
  const isDev = process.env.NODE_ENV !== "production";

  const client = new PrismaClient({
    log: isDev ? devLogTargets : prodLogTargets,
    errorFormat: isDev ? "pretty" : "minimal",
    datasources: {
      db: {
        url: process.env.DATABASE_URL,
      },
    },
  });

  if (isDev) {
    // @ts-expect-error — $on is typed for PrismaClient<{log: LogDefinition[]}>
    client.$on("query", (e: Prisma.QueryEvent) => {
      if (e.duration > 2000) {
        console.warn(
          `[prisma] slow query (${e.duration}ms):\n${e.query}\nparams: ${e.params}`
        );
      }
    });
  }

  return client;
}

// ---------------------------------------------------------------------------
// Global singleton (prevents multiple instances in Next.js dev hot-reload)
// ---------------------------------------------------------------------------
const globalForPrisma = globalThis as unknown as {
  prisma?: ReturnType<typeof createPrismaClient>;
};

export const prisma = globalForPrisma.prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}

// ---------------------------------------------------------------------------
// Graceful shutdown — Phase 6B
// Disconnect the connection pool cleanly when the container receives SIGTERM
// (Docker stop, App Platform rolling deployment, etc.).
// Without this, in-flight connections may be dropped abruptly and the pool
// may emit connection-leak warnings in the next container's startup logs.
// ---------------------------------------------------------------------------
if (process.env.NODE_ENV === "production" && typeof process !== "undefined" && typeof process.once === "function") {
  process.once("SIGTERM", async () => {
    await prisma.$disconnect();
  });
}

export default prisma;
