import NextAuth from "next-auth";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { authConfig } from "@/auth.config";
import { createRateLimiter } from "@/lib/rate-limit";

// ──────────────────────────────────────────────────────────────────────
// Rate limiters — route-specific in-memory limits from lib/rate-limit.ts
// ──────────────────────────────────────────────────────────────────────

/** Auth API mutations (POST): 60 req / 15 min per IP (campus NAT safe) */
const authRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 60,
  keyPrefix: "rl_auth",
});

/** Registration mutations (POST): 60 req / 15 min per IP (campus NAT safe) */
const registrationRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  maxRequests: 60,
  keyPrefix: "rl_registration",
});

/** AI Chat API: 30 req / min per IP */
const chatRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 30,
  keyPrefix: "rl_chat",
});

/** General API: 120 req / 60 sec per IP */
const apiRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 120,
  keyPrefix: "rl_api",
});

/** Public pages / fallback: 100 req / sec per IP */
const globalRateLimiter = createRateLimiter({
  windowMs: 1000,
  maxRequests: 100,
  keyPrefix: "rl_global",
});

// ──────────────────────────────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────────────────────────────

function getClientIp(request: NextRequest): string {
  return (
    request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-real-ip") ||
    request.headers.get("x-forwarded-for")?.split(",")[0].trim() ||
    "127.0.0.1"
  );
}

/** Pick the appropriate rate limiter based on the request path and method. */
function selectRateLimiter(pathname: string, method: string) {
  const isMutation = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";

  // Public AI chat endpoint
  if (pathname.startsWith("/api/chat") && isMutation) {
    return { limiter: chatRateLimiter, limit: 30, label: "chat" };
  }

  // Auth-related mutations (avoid locking out GET page views or /api/auth/session)
  if (
    isMutation &&
    (pathname.startsWith("/api/auth") ||
      pathname.startsWith("/login") ||
      pathname.startsWith("/register") ||
      pathname.startsWith("/forgot-password") ||
      pathname.startsWith("/reset-password"))
  ) {
    return { limiter: authRateLimiter, limit: 60, label: "auth" };
  }

  // On-spot registration mutations
  if (isMutation && pathname.startsWith("/onspot-registration")) {
    return { limiter: registrationRateLimiter, limit: 60, label: "registration" };
  }

  // All other API routes
  if (pathname.startsWith("/api/")) {
    return { limiter: apiRateLimiter, limit: 120, label: "api" };
  }

  // Public pages
  return { limiter: globalRateLimiter, limit: 100, label: "global" };
}

function rateLimitResponse(
  limit: number,
  remaining: number,
  reset: number,
) {
  return new NextResponse("Too many requests. Please try again later.", {
    status: 429,
    headers: {
      "X-RateLimit-Limit": limit.toString(),
      "X-RateLimit-Remaining": remaining.toString(),
      "X-RateLimit-Reset": reset.toString(),
      "Retry-After": Math.ceil((reset - Date.now()) / 1000).toString(),
    },
  });
}

// ──────────────────────────────────────────────────────────────────────
// Middleware — NextAuth auth() wrapper + rate limiting
// ──────────────────────────────────────────────────────────────────────
//
// The `auth()` export from NextAuth wraps our middleware function so that
// the `authorized()` callback defined in auth.config.ts is automatically
// invoked on every matched request.  This ensures protected routes are
// gated by role/login status without any extra code here.
//
// Flow per request:
//   1. Rate-limit check (below)
//   2. NextAuth resolves the session token (edge-safe, no Prisma)
//   3. `authorized()` callback in authConfig runs → returns true/false
//   4. If false → NextAuth redirects to signIn page automatically
// ──────────────────────────────────────────────────────────────────────

const { auth } = NextAuth(authConfig);

export default auth(async function middleware(request) {
  const ip = getClientIp(request);
  const pathname = request.nextUrl.pathname;

  // ── Rate limiting ──────────────────────────────────────────────────
  const { limiter, limit, label } = selectRateLimiter(pathname, request.method);

  if (limiter) {
    try {
      const { success, remaining, reset } = await limiter.limit(`${label}:${ip}`);

      if (!success) {
        return rateLimitResponse(limit, remaining, reset);
      }
    } catch {
      // If rate-limiter fails unexpectedly, fail open to avoid
      // blocking all traffic.  The error will be captured by Sentry.
      console.error("[middleware] Rate limiter error, failing open");
    }
  }

  // Auth enforcement is handled automatically by the auth() wrapper
  // calling the authorized() callback in auth.config.ts.
  return NextResponse.next();
});

// ──────────────────────────────────────────────────────────────────────
// Matcher — which routes this middleware applies to
// ──────────────────────────────────────────────────────────────────────

export const config = {
  matcher: [
    /*
     * Match all request paths except for the ones starting with:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico, sitemap.xml, robots.txt (metadata files)
     */
    "/((?!_next/static|_next/image|favicon.ico|sitemap.xml|robots.txt).*)",
  ],
};
