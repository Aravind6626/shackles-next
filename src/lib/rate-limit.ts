import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { prisma } from "@/lib/prisma";

export interface RateLimitConfig {
  maxRequests: number;
  windowMs: number;
  keyPrefix?: string;
  /**
   * What to do when the shared store is unavailable.
   * Sensitive routes should use "closed" (the default) so an outage cannot be
   * used to bypass brute-force / abuse protection.
   */
  failureMode?: "closed" | "open";
}

export interface RateLimitResult {
  success: boolean;
  limit: number;
  remaining: number;
  reset: number;
  storeError?: boolean;
}

export const rateLimitPresets = {
  chat: { maxRequests: 50, windowMs: 24 * 60 * 60 * 1000 }, // 50 per day
  api: { maxRequests: 60, windowMs: 60 * 1000 }, // 60 per minute
  auth: { maxRequests: 10, windowMs: 15 * 60 * 1000 }, // 10 per 15 minutes
  authIp: { maxRequests: 30, windowMs: 15 * 60 * 1000 }, // 30 per 15 minutes per IP
  registration: { maxRequests: 10, windowMs: 15 * 60 * 1000 }, // 10 per 15 minutes
  upload: { maxRequests: 5, windowMs: 60 * 1000 }, // 5 per minute
};

// ---------------------------------------------------------------------------
// In-memory fallback (tests and explicit RATE_LIMIT_STORE=memory only)
// ---------------------------------------------------------------------------

const memoryStore = new Map<string, { count: number; reset: number }>();
const MAX_STORE_SIZE = 10_000;
let lastPruneAt = 0;

function pruneExpiredEntries(now: number) {
  if (memoryStore.size < MAX_STORE_SIZE && now - lastPruneAt < 60_000) return;
  lastPruneAt = now;
  for (const [key, entry] of memoryStore) {
    if (now > entry.reset) {
      memoryStore.delete(key);
    }
  }
  while (memoryStore.size >= MAX_STORE_SIZE) {
    const oldestKey = memoryStore.keys().next().value;
    if (oldestKey === undefined) break;
    memoryStore.delete(oldestKey);
  }
}

function consumeMemory(
  bucketKey: string,
  config: { maxRequests: number; windowMs: number }
): RateLimitResult {
  const { maxRequests, windowMs } = config;
  const now = Date.now();
  pruneExpiredEntries(now);
  const existing = memoryStore.get(bucketKey);

  if (!existing || now > existing.reset) {
    const reset = now + windowMs;
    memoryStore.set(bucketKey, { count: 1, reset });
    return {
      success: true,
      limit: maxRequests,
      remaining: maxRequests - 1,
      reset,
    };
  }

  if (existing.count >= maxRequests) {
    return {
      success: false,
      limit: maxRequests,
      remaining: 0,
      reset: existing.reset,
    };
  }

  existing.count += 1;
  return {
    success: true,
    limit: maxRequests,
    remaining: maxRequests - existing.count,
    reset: existing.reset,
  };
}

/** Test-only helper to clear process-local counters between test cases. */
export function resetMemoryRateLimitStoreForTests() {
  memoryStore.clear();
  lastPruneAt = 0;
}

function shouldUseMemoryStore() {
  return process.env.NODE_ENV === "test" || process.env.RATE_LIMIT_STORE === "memory";
}

function hashKey(value: string) {
  return createHash("sha256").update(value).digest("hex").slice(0, 32);
}

// ---------------------------------------------------------------------------
// Shared PostgreSQL store
// ---------------------------------------------------------------------------

type RateLimitRow = { count: number | bigint; reset_at: Date | string };

async function consumeSharedStore(
  bucketKey: string,
  windowMs: number
): Promise<{ count: number; reset: number }> {
  const now = new Date();
  const resetAt = new Date(now.getTime() + windowMs);

  // Single atomic upsert: increment if the window is still active, otherwise
  // start a new window. The caller receives the authoritative count.
  const rows = await prisma.$queryRaw<RateLimitRow[]>`
    INSERT INTO "RateLimitBucket" ("key", "count", "reset_at", "updated_at")
    VALUES (${bucketKey}, 1, ${resetAt}, ${now})
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE
        WHEN "RateLimitBucket"."reset_at" <= ${now} THEN 1
        ELSE "RateLimitBucket"."count" + 1
      END,
      "reset_at" = CASE
        WHEN "RateLimitBucket"."reset_at" <= ${now} THEN ${resetAt}
        ELSE "RateLimitBucket"."reset_at"
      END,
      "updated_at" = ${now}
    RETURNING "count", "reset_at"
  `;

  const row = rows[0];
  if (!row) {
    throw new Error("Rate limit store returned no row");
  }

  const count = Number(row.count);
  const resetDate = row.reset_at instanceof Date ? row.reset_at : new Date(row.reset_at);
  if (!Number.isFinite(count) || Number.isNaN(resetDate.getTime())) {
    throw new Error("Rate limit store returned an invalid row");
  }

  // Opportunistic cleanup of long-expired buckets (skip fire-and-forget on
  // serverless Vercel where unawaited promises may be cut off after response).
  if (process.env.VERCEL !== "1" && Math.random() < 0.01) {
    const cutoff = new Date(now.getTime() - Math.max(windowMs, 60 * 60 * 1000));
    void prisma.rateLimitBucket
      .deleteMany({ where: { resetAt: { lt: cutoff } } })
      .catch(() => {});
  }

  return { count, reset: resetDate.getTime() };
}

// ---------------------------------------------------------------------------
// Client identity (trusted-proxy aware)
// ---------------------------------------------------------------------------

type TrustedProxyMode = "vercel" | "cloudflare" | "xff" | "none";

let warnedMissingTrustProxy = false;

function resolveTrustedProxyMode(): TrustedProxyMode {
  const configured = process.env.RATE_LIMIT_TRUST_PROXY?.trim().toLowerCase();
  if (configured) {
    if (configured === "vercel") return "vercel";
    if (configured === "cloudflare" || configured === "cf") return "cloudflare";
    if (configured === "1" || configured === "true" || configured === "xff") return "xff";
    if (configured === "0" || configured === "false" || configured === "none") return "none";
  }

  // Vercel sets this env var and overwrites the forwarding headers at its edge.
  if (process.env.VERCEL === "1") return "vercel";
  // Local development convenience only; production must configure explicitly.
  if (process.env.NODE_ENV !== "production") return "xff";

  if (!warnedMissingTrustProxy) {
    warnedMissingTrustProxy = true;
    console.warn(
      "[rate-limit] RATE_LIMIT_TRUST_PROXY is unset in a non-Vercel production environment; " +
        "all anonymous callers will share the 'ip_unknown' bucket until it is configured " +
        "(set to 'cloudflare', 'vercel', or 'xff' behind a trusted proxy)."
    );
  }
  return "none";
}

function normalizeIp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let candidate = raw.trim().replace(/^"|"$/g, "");
  // Tolerate bracketed IPv6 (and optional :port) forms.
  if (candidate.startsWith("[")) {
    const closing = candidate.indexOf("]");
    if (closing > 0) candidate = candidate.slice(1, closing);
  }
  // Strip IPv4-mapped IPv6 prefix so both spellings share one bucket.
  if (candidate.toLowerCase().startsWith("::ffff:")) {
    const mapped = candidate.slice(7);
    if (isIP(mapped) === 4) candidate = mapped;
  }
  return isIP(candidate) ? candidate.toLowerCase() : null;
}

function resolveClientIp(headers: Headers): string | null {
  const mode = resolveTrustedProxyMode();

  if (mode === "none") {
    return null;
  }

  if (mode === "cloudflare") {
    return normalizeIp(headers.get("cf-connecting-ip"));
  }

  if (mode === "vercel") {
    // Vercel overwrites x-real-ip at the edge; fall back to the rightmost
    // x-forwarded-for entry (the address appended by the trusted proxy).
    const realIp = normalizeIp(headers.get("x-real-ip"));
    if (realIp) return realIp;
  }

  // Never trust the leftmost x-forwarded-for value: clients can prepend it.
  // The rightmost value is the one added by the trusted reverse proxy.
  const forwarded = headers.get("x-forwarded-for");
  if (!forwarded) return null;
  const parts = forwarded.split(",");
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const ip = normalizeIp(parts[i]);
    if (ip) return ip;
  }
  return null;
}

/**
 * Stable, anonymized per-client identifier for rate limiting.
 * Returns a hashed key so raw IP addresses are never stored in the DB.
 */
export function getClientIdentifierFromHeaders(headers: Headers): string {
  const ip = resolveClientIp(headers);
  if (!ip) return "ip_unknown";
  return `ip_${hashKey(ip)}`;
}

export function getClientIdentifier(req: { headers: Headers }): string {
  return getClientIdentifierFromHeaders(req.headers);
}

// ---------------------------------------------------------------------------
// Limiter factory
// ---------------------------------------------------------------------------

export function createRateLimiter(config: RateLimitConfig) {
  const { maxRequests, windowMs, keyPrefix = "rl", failureMode = "closed" } = config;

  return {
    async limit(identifier: string): Promise<RateLimitResult> {
      const bucketKey = `${keyPrefix}:${hashKey(identifier)}`;

      if (shouldUseMemoryStore()) {
        return consumeMemory(bucketKey, { maxRequests, windowMs });
      }

      try {
        const { count, reset } = await consumeSharedStore(bucketKey, windowMs);
        return {
          success: count <= maxRequests,
          limit: maxRequests,
          remaining: Math.max(0, maxRequests - count),
          reset,
        };
      } catch (error) {
        console.error("[rate-limit] Shared rate-limit store error:", error);
        if (failureMode === "open") {
          // Explicit opt-in best-effort fallback for non-sensitive endpoints.
          return consumeMemory(bucketKey, { maxRequests, windowMs });
        }
        // Fail closed for sensitive routes: deny rather than silently disabling
        // brute-force / abuse protection during a store outage.
        return {
          success: false,
          limit: maxRequests,
          remaining: 0,
          reset: Date.now() + windowMs,
          storeError: true,
        };
      }
    },
  };
}

export type RateLimiter = ReturnType<typeof createRateLimiter>;
