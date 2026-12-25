import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  deleteMany: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: mocks.queryRaw,
    rateLimitBucket: { deleteMany: mocks.deleteMany },
  },
}));

import {
  createRateLimiter,
  getClientIdentifierFromHeaders,
  resetMemoryRateLimitStoreForTests,
} from "@/lib/rate-limit";

describe("rate limiting", () => {
  beforeEach(() => {
    resetMemoryRateLimitStoreForTests();
    mocks.queryRaw.mockReset();
    mocks.deleteMany.mockReset();
    mocks.deleteMany.mockResolvedValue({ count: 0 });
    vi.unstubAllEnvs();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("consumes memory buckets up to the configured maximum", async () => {
    const limiter = createRateLimiter({ maxRequests: 2, windowMs: 1000, keyPrefix: "test" });

    const first = await limiter.limit("same-client");
    const second = await limiter.limit("same-client");
    const third = await limiter.limit("same-client");
    const other = await limiter.limit("different-client");

    expect(first.success).toBe(true);
    expect(second.success).toBe(true);
    expect(third.success).toBe(false);
    expect(other.success).toBe(true);
  });

  it("uses the shared store outside tests and fails closed on store errors", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("RATE_LIMIT_STORE", "postgres");
    vi.stubEnv("RATE_LIMIT_TRUST_PROXY", "none");
    mocks.queryRaw.mockRejectedValue(new Error("db unavailable"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const limiter = createRateLimiter({ maxRequests: 5, windowMs: 1000, keyPrefix: "test" });
    const result = await limiter.limit("client");

    expect(result.success).toBe(false);
    expect(result.storeError).toBe(true);
    expect(result.remaining).toBe(0);
  });

  it("uses the shared store and hashes bucket identifiers", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("RATE_LIMIT_STORE", "postgres");
    mocks.queryRaw.mockResolvedValue([{ count: 1, reset_at: new Date(Date.now() + 1000) }]);

    const limiter = createRateLimiter({ maxRequests: 5, windowMs: 1000, keyPrefix: "test" });
    const result = await limiter.limit("203.0.113.10");

    expect(result.success).toBe(true);
    const [strings, bucketKey] = mocks.queryRaw.mock.calls[0];
    expect(bucketKey).not.toContain("203.0.113.10");
    expect(bucketKey).toMatch(/^test:[a-f0-9]{32}$/);
    expect(strings).toBeDefined();
  });

  it("extracts the rightmost valid forwarded address rather than a spoofed leftmost value", () => {
    vi.stubEnv("RATE_LIMIT_TRUST_PROXY", "xff");
    const headers = new Headers({
      "x-forwarded-for": "6.6.6.6, 198.51.100.4, 203.0.113.9",
    });

    const identifier = getClientIdentifierFromHeaders(headers);
    const legitimate = getClientIdentifierFromHeaders(
      new Headers({ "x-forwarded-for": "203.0.113.9" })
    );

    expect(identifier).toBe(legitimate);
    expect(identifier).toMatch(/^ip_[a-f0-9]{32}$/);
    expect(identifier).not.toContain("203.0.113.9");
  });

  it("normalizes IPv4-mapped IPv6 addresses into the same bucket", () => {
    vi.stubEnv("RATE_LIMIT_TRUST_PROXY", "xff");
    const mapped = getClientIdentifierFromHeaders(
      new Headers({ "x-forwarded-for": "::ffff:203.0.113.9" })
    );
    const plain = getClientIdentifierFromHeaders(
      new Headers({ "x-forwarded-for": "203.0.113.9" })
    );

    expect(mapped).toBe(plain);
  });

  it("ignores forwarding headers when no trusted proxy is configured", () => {
    vi.stubEnv("RATE_LIMIT_TRUST_PROXY", "none");
    const identifier = getClientIdentifierFromHeaders(
      new Headers({ "x-forwarded-for": "203.0.113.9", "x-real-ip": "203.0.113.9" })
    );

    expect(identifier).toBe("ip_unknown");
  });

  it("prefers the platform-provided IP on Vercel", () => {
    vi.stubEnv("RATE_LIMIT_TRUST_PROXY", "vercel");
    const identifier = getClientIdentifierFromHeaders(
      new Headers({
        "x-real-ip": "203.0.113.9",
        "x-forwarded-for": "6.6.6.6, 203.0.113.9",
      })
    );

    expect(identifier).toBe(
      getClientIdentifierFromHeaders(new Headers({ "x-forwarded-for": "203.0.113.9" }))
    );
  });
});
