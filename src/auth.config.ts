import type { NextAuthConfig } from "next-auth";

/**
 * Edge-safe Auth.js configuration — NO Prisma imports.
 * Used by src/middleware.ts so the Edge runtime never touches Node-only modules.
 * The full config (with PrismaAdapter, bcrypt, events) lives in src/auth.ts.
 *
 * Note: jwt and session callbacks MUST be defined here, not in auth.ts,
 * so the Edge runtime (proxy.ts) can map token.role to session.user.role during `authorized()`.
 */
export const authConfig: NextAuthConfig = {
  secret: process.env.AUTH_SECRET ?? process.env.SESSION_SECRET,
  pages: {
    signIn: "/login",
    error: "/login",
  },
  providers: [],
  callbacks: {
    /**
     * jwt callback — runs when a token is created or updated.
     * Stores id and role from the user object (available on first sign-in).
     */
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id;
        token.role = user.role;
        token.sessionVersion = user.sessionVersion ?? 0;
      }
      return token;
    },
    /**
     * session callback — shapes the session object exposed to the client.
     * Reads id and role from the JWT token.
     */
    async session({ session, token }) {
      if (session.user) {
        if (token.id) {
          session.user.id = token.id;
        }
        if (token.role) {
          session.user.role = token.role;
        }
        session.user.sessionVersion = typeof token.sessionVersion === "number" ? token.sessionVersion : 0;
      }
      return session;
    },
    authorized({ auth, request: { nextUrl } }) {
      const isLoggedIn = !!auth?.user;
      const pathname = nextUrl.pathname;
      const userRole = auth?.user?.role as string | undefined;

      const isStaff =
        userRole === "ADMIN" ||
        userRole === "COORDINATOR" ||
        userRole === "VOLUNTEER";
      const isPathOrChild = (base: string) =>
        pathname === base || pathname.startsWith(`${base}/`);

      // --- 1. Public API routes ---
      if (
        pathname === "/api/health" ||
        pathname.startsWith("/api/auth") ||
        pathname === "/api/chat" ||
        pathname === "/api/register" ||
        pathname === "/api/onspot-register"
      ) {
        return true;
      }

      // --- 2. Administrative API routes ---
      // Each route also performs its own authorization; these edge rules keep
      // the surface area aligned with the module's intended audience.
      const isAdminApi = pathname.startsWith("/api/admin");
      if (isAdminApi) {
        if (!isLoggedIn || !isStaff) return false;

        // Attendance export and abstract ZIP downloads support assigned
        // coordinators as well as admins (enforced again inside the handlers).
        if (
          isPathOrChild("/api/admin/csv/attendance") ||
          isPathOrChild("/api/admin/download-abstracts")
        ) {
          return userRole === "ADMIN" || userRole === "COORDINATOR";
        }

        return userRole === "ADMIN";
      }

      // --- 3. Administrative UI routes ---
      const isAdminRoute = pathname.startsWith("/admin");
      if (isAdminRoute) {
        if (!isLoggedIn || !isStaff) return false;

        // Scanner terminals are available to all staff roles.
        if (isPathOrChild("/admin/scanner")) {
          return true;
        }

        // Marking and registration/submission management are coordinator+ only.
        if (
          isPathOrChild("/admin/marking") ||
          isPathOrChild("/admin/event-registrations") ||
          isPathOrChild("/admin/paper-submissions")
        ) {
          return userRole === "ADMIN" || userRole === "COORDINATOR";
        }

        // Everything else under /admin is SuperAdmin-only.
        return userRole === "ADMIN";
      }

      // --- 4. Protected user routes ---
      // Route groups like (protected) are not part of the URL path.
      const isUserRoute =
        pathname.startsWith("/userDashboard") ||
        pathname.startsWith("/accommodation") ||
        pathname.startsWith("/submit-abstract");
      if (isUserRoute) {
        return isLoggedIn;
      }

      // --- 5. Other API routes ---
      if (pathname.startsWith("/api/")) {
        return isLoggedIn;
      }

      return true;
    },
  },
};
