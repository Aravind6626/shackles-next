// next.config.mjs
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { withSentryConfig } = require("@sentry/nextjs");

const activePublicDomain = process.env.ACTIVE_PUBLIC_DOMAIN?.trim() || "";

// Normalize ACTIVE_PUBLIC_DOMAIN to a hostname if a full URL is provided
const activePublicDomainHost = activePublicDomain
    ? (() => {
      try {
        const url = new URL(activePublicDomain);
        return url.hostname;
      } catch {
        // If it's already just a hostname, keep as-is
        return activePublicDomain;
      }
    })()
    : "";

// Cloudflare R2 endpoint host (derived from R2_ENDPOINT or R2_ACCOUNT_ID)
const r2EndpointHost = (() => {
  const raw =
    process.env.R2_ENDPOINT ||
    (process.env.R2_ACCOUNT_ID
      ? `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`
      : "");
  if (!raw) return "";
  try {
    return new URL(raw).hostname;
  } catch {
    return "";
  }
})();

// Cloudflare R2 public base URL host (optional r2.dev or custom domain)
const r2PublicHost = process.env.R2_PUBLIC_BASE_URL
  ? (() => {
      try {
        return new URL(process.env.R2_PUBLIC_BASE_URL).hostname;
      } catch {
        return "";
      }
    })()
  : "";

// Canonical list of remote hosts that we trust for images
const remoteHosts = Array.from(
  new Set(
    [
      // Avatars
      "ui-avatars.com",

      // App public domain (NEXT_PUBLIC_APP_URL / ACTIVE_PUBLIC_DOMAIN)
      activePublicDomainHost,

      // Cloudflare R2 hosts
      r2EndpointHost,
      r2PublicHost,
    ].filter(Boolean)
  )
);

/** @type {import('next').NextConfig} */
const nextConfig = {
  // 0. Standalone output only when explicitly requested (e.g. Docker builds).
  // Vercel handles Next.js deployment packaging natively.
  ...(process.env.STANDALONE === "true" ? { output: "standalone" } : {}),

  // 1. Image & Optimization Settings
  images: {
    remotePatterns: remoteHosts.map((hostname) => ({
      protocol: "https",
      hostname,
      pathname: "/**",
    })),
  },
  compress: true,
  poweredByHeader: false,
  productionBrowserSourceMaps: false,

  // 2. Server Packages
  serverExternalPackages: ["sharp", "pdfkit"],

  // 3. Webpack Configuration
  webpack: (config) => {
    config.resolve.fallback = {
      ...config.resolve.fallback,
      fs: false,
      path: false,
      crypto: false,
    };

    return config;
  },

  // 4. Dev Server Settings (development only)
  ...(process.env.NODE_ENV === "development"
      ? {
        onDemandEntries: {
          maxInactiveAge: 60 * 1000,
          pagesBufferLength: 8,
        },
      }
      : {}),

  // 5. Security Headers
  async headers() {
    const imgSrcHosts = remoteHosts.map((h) => `https://${h}`).join(" ");
    const isDev = process.env.NODE_ENV === "development";

    // In dev we allow eval for React Refresh and inline for HMR tooling.
    // Both dev and prod allow 'wasm-unsafe-eval' so zxing-wasm / barcode-detector
    // can compile its QR decoding WASM module.
    const scriptSrc = isDev
        ? "'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'"
        : "'self' 'unsafe-inline' 'wasm-unsafe-eval'";

    // Only emit upgrade-insecure-requests on HTTPS production deployments
    // (sending it on http://localhost upgrades CSS/JS/font requests to broken https://).
    const isLocalHttpApp =
      /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(
        process.env.NEXT_PUBLIC_APP_URL || ""
      );
    const shouldUpgradeInsecure = !isDev && !isLocalHttpApp;

    // Only trust wildcard R2 domains when explicit R2 hosts aren't configured.
    const r2CspHosts =
      r2EndpointHost || r2PublicHost
        ? ""
        : " https://*.r2.cloudflarestorage.com https://*.r2.dev";

    const csp = [
      "default-src 'self'",
      `script-src ${scriptSrc}`,
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      // Allow images from self, data, blob, remoteHosts, and configured R2 hosts
      `img-src 'self' data: blob: ${imgSrcHosts}${r2CspHosts}`,
      "font-src 'self' https://fonts.gstatic.com",
      // Allow XHR/WebSocket/fetch to these origins (R2 + Gemini + Sentry)
      `connect-src 'self' blob:${r2EndpointHost ? ` https://${r2EndpointHost}` : ""}${r2PublicHost ? ` https://${r2PublicHost}` : ""}${r2CspHosts} https://*.googleapis.com https://fastly.jsdelivr.net https://*.sentry.io`,
      "media-src 'self' data:",
      "frame-src 'self' https://www.google.com",
      "worker-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      ...(shouldUpgradeInsecure ? ["upgrade-insecure-requests"] : []),
    ].join("; ");

    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(self), microphone=(), geolocation=()",
          },
          ...(shouldUpgradeInsecure
            ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]
            : []),
          {
            key: "Content-Security-Policy",
            value: csp,
          },
        ],
      },
    ];
  },
  // 6. Turbopack acknowledge (Required by Next.js 16 when custom webpack config exists)
  turbopack: {},
};

// 6. Sentry Wrapper
export default typeof withSentryConfig === "function"
    ? withSentryConfig(nextConfig, {
      // For all available options, see:
      // https://github.com/getsentry/sentry-webpack-plugin#options

      org: process.env.SENTRY_ORG,
      project: process.env.SENTRY_PROJECT,

      // Only print logs for uploading source maps in CI
      silent: !process.env.CI,

      // For all available options, see:
      // https://docs.sentry.io/platforms/javascript/guides/nextjs/manual-setup/

      // Upload a larger set of source maps for prettier stack traces (increases build time)
      widenClientFileUpload: true,

      // Automatically annotate React components to show their full name in breadcrumbs and session replay
      reactComponentAnnotation: {
        enabled: true,
      },

      // Route browser requests to Sentry through a Next.js rewrite to circumvent ad-blockers.
      // This can increase your server load as well as your hosting bill.
      // Note: Check that the configured route will not match with your Next.js middleware, otherwise reporting of client-
      // side errors will fail.
      tunnelRoute: "/monitoring",

      // Hides source maps from generated client bundles
      hideSourceMaps: true,

      // Automatically tree-shake Sentry logger statements to reduce bundle size
      disableLogger: true,
    })
    : nextConfig;
