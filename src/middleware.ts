import NextAuth from "next-auth";
import { NextResponse } from "next/server";
import { authConfig } from "@/auth.config";

// ──────────────────────────────────────────────────────────────────────
// Middleware — NextAuth auth() wrapper
// ──────────────────────────────────────────────────────────────────────
// The `auth()` export from NextAuth wraps our middleware function so that
// the `authorized()` callback defined in auth.config.ts is automatically
// invoked on every matched request. This enforces login/role gates at the edge.
//
// Stateful rate limiting is intentionally NOT performed here: middleware runs
// on the Edge runtime where the shared PostgreSQL store is unavailable and
// spoofable forwarding headers previously allowed bypasses. Rate limits are
// enforced in the Node route handlers and server actions using the shared
// store in src/lib/rate-limit.ts.
// ──────────────────────────────────────────────────────────────────────

const { auth } = NextAuth(authConfig);

export default auth(async function middleware() {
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
