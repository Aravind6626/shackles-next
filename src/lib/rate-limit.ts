export interface RateLimitConfig {
  maxRequests: number;
  windowMs: number;
  keyPrefix?: string;
}

export interface RateLimitResult {
  success: boolean;
  limit: number;
  remaining: number;
  reset: number;
}

export const rateLimitPresets = {
  chat: { maxRequests: 50, windowMs: 24 * 60 * 60 * 1000 },         // 50 per day
  api: { maxRequests: 60, windowMs: 60 * 1000 },                     // 60 per minute
  auth: { maxRequests: 10, windowMs: 15 * 60 * 1000 },               // 10 per 15 minutes
  registration: { maxRequests: 10, windowMs: 15 * 60 * 1000 },       // 10 per 15 minutes
  upload: { maxRequests: 5, windowMs: 60 * 1000 },                   // 5 per minute
};

const store = new Map<string, { count: number; reset: number }>();
const MAX_STORE_SIZE = 10_000;
let lastPruneAt = 0;

function pruneExpiredEntries(now: number) {
  // Prune at most once per minute unless the map grows past MAX_STORE_SIZE.
  if (store.size < MAX_STORE_SIZE && now - lastPruneAt < 60_000) return;
  lastPruneAt = now;
  for (const [key, entry] of store) {
    if (now > entry.reset) {
      store.delete(key);
    }
  }
  // If still oversized (e.g. burst of unique IPs), evict oldest entries.
  while (store.size >= MAX_STORE_SIZE) {
    const oldestKey = store.keys().next().value;
    if (oldestKey === undefined) break;
    store.delete(oldestKey);
  }
}

export function getClientIdentifier(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  return "unknown";
}

export function createRateLimiter(config: RateLimitConfig) {
  const { maxRequests, windowMs, keyPrefix = "rl" } = config;

  return {
    async limit(identifier: string): Promise<RateLimitResult> {
      const now = Date.now();
      pruneExpiredEntries(now);
      const key = `${keyPrefix}:${identifier}`;
      const existing = store.get(key);

      if (!existing || now > existing.reset) {
        const reset = now + windowMs;
        store.set(key, { count: 1, reset });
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
    },
  };
}