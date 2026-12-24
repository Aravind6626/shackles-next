# Shackles Symposium — Tech Stack

> Full-stack event management platform for college symposiums — registration, payments, QR-based logistics, team management, scoring, and admin dashboards.

---

## Core Framework

| Layer | Technology | Version |
|-------|-----------|---------|
| **Framework** | [Next.js](https://nextjs.org/) (App Router) | `^16.2.4` |
| **Language** | [TypeScript](https://www.typescriptlang.org/) | `^5.9.3` |
| **Runtime** | [Node.js](https://nodejs.org/) | `20` (Alpine) |
| **React** | [React](https://react.dev/) | `^19.2.5` |
| **Bundler** | [Turbopack](https://turbo.build/pack) | Built-in (via `next dev --turbopack`) |
| **Module Target** | ESNext / Bundler resolution | — |

- **App Router** with file-system routing (`src/app/`)
- **Server Components** by default, Client Components opt-in
- **Server Actions** (`src/server/actions/`) for mutations
- **API Route Handlers** (`src/app/api/`) for REST endpoints
- **Standalone output** mode for Docker deployments

---

## Database

| Component | Technology | Details |
|-----------|-----------|---------|
| **Database** | [Supabase PostgreSQL](https://supabase.com/) + `pgvector` | `pgvector/pgvector:pg16` (local/CI) |
| **ORM** | [Prisma](https://www.prisma.io/) | `^5.19.1` |
| **Adapter** | `@prisma/client` | `^5.19.1` |

### Prisma Highlights

- **Schema location:** `prisma/schema.prisma` (582 lines, 20+ models)
- **Migrations:** version-controlled in `prisma/migrations/`
- **Seed scripts:** `prisma/seed.ts` and `prisma/seed-users.ts` (via `tsx`)
- **Dual URL config:** `DATABASE_URL` (pooler) + `DIRECT_DATABASE_URL` (direct TCP for migrations)
- **Key models:** `User`, `Event`, `Team`, `Payment`, `EventRegistration`, `MarkingCriteria`, `JudgeMarking`, `Session`

---

## Authentication & Authorization

| Component | Technology | Details |
|-----------|-----------|---------|
| **Auth Library** | [NextAuth.js v5](https://authjs.dev/) (beta) | `5.0.0-beta.28` |
| **Adapter** | `@auth/prisma-adapter` | `^2.11.2` |
| **Provider** | Credentials (email + password) | — |
| **Password Hashing** | [bcryptjs](https://github.com/nicolo-ribaudo/bcryptjs) | `^3.0.3` |
| **JWT** | NextAuth v5 built-in | — |
| **Session Strategy** | JWT | 7-day max age |

### Roles & Permissions

```
APPLICANT → PARTICIPANT → VOLUNTEER → COORDINATOR → ADMIN
```

- **RBAC:** TypeScript role-permission map (`src/lib/permissions.ts`)
- **Permissions:** `SCAN_ATTENDANCE`, `SCAN_KIT`, `ONSPOT_INDIVIDUAL_REG`, `ONSPOT_TEAM_REG`, `MANAGE_TEAMS`, `MANAGE_SCORES`, `MANAGE_SUBMISSIONS`

---

## Styling & UI

| Component | Technology | Version |
|-----------|-----------|---------|
| **CSS Framework** | [Tailwind CSS](https://tailwindcss.com/) | `v4.2.4` |
| **PostCSS Plugin** | `@tailwindcss/postcss` | `^4.2.4` |
| **Utility Merging** | [tailwind-merge](https://github.com/dcastil/tailwind-merge) | `^3.5.0` |
| **Conditional Classes** | [clsx](https://github.com/lukeed/clsx) | `^2.1.1` |
| **Icons** | [Lucide React](https://lucide.dev/) | `^0.563.0` |

- Custom `@utility` directives (`btn-primary`, `input-field`, `card`)
- Tailwind CSS v4 (CSS-first config via `@import 'tailwindcss'`)

---

## Storage & Media

| Component | Technology | Details |
|-----------|-----------|---------|
| **Object Storage** | [Cloudflare R2](https://developers.cloudflare.com/r2/) (S3-compatible) | Production (`STORAGE_PROVIDER=r2`) |
| **Local Storage** | File system (`storage/`) | Development (`STORAGE_PROVIDER=local`) |
| **AWS SDK** | `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` | `^3.888.0` |
| **Image Processing** | [sharp](https://sharp.pixelplumbing.com/) | `^0.35.6` |
| **Client Compression** | [browser-image-compression](https://github.com/nicolo-ribaudo/browser-image-compression) | `^2.0.2` |

- Configurable via `STORAGE_PROVIDER` env (`local` | `r2`)
- Public URL support for QR email images via `R2_PUBLIC_BASE_URL`
- Presigned URLs for private payment proofs and paper submissions

---

## Email

| Component | Technology | Details |
|-----------|-----------|---------|
| **Transactional Email** | Resend REST API (production primary) | `fetch` |
| **SMTP (test & fallback)** | [Nodemailer](https://nodemailer.com/) | `^10.6.3` |

- Used for: payment verification, team creation, team lock, event registration confirmations
- Graceful fallback: silently fails in dev when keys are not set

---

## AI / RAG

| Component | Technology | Details |
| --- | --- | --- |
| **AI / LLM** | [Google Generative AI](https://ai.google.dev/) (Gemini) | `@google/genai ^1.52.0` |
| **Vector Store** | PostgreSQL 16 + `pgvector` | `rule_chunks` table (`prisma/sql/rag_init.sql`) |

- Event-scoped chatbot accessible to all visitors via `/api/chat` (rate-limited)
- Activated via `GEMINI_API_KEY`

---

## QR Code & Scanner

| Component | Technology | Details |
|-----------|-----------|---------|
| **QR Scanner (primary)** | [html5-qrcode](https://github.com/nicolo-ribaudo/html5-qrcode) | `^2.3.8` |
| **QR Scanner (alt)** | [@yudiel/react-qr-scanner](https://github.com/yudielcovo/react-qr-scanner) | `^2.5.1` |

- Mobile-first QR scanning for attendance & kit distribution
- Dynamic QR tokens with expiry for anti-replay protection

---

## PDF Generation

| Component | Technology | Version |
|-----------|-----------|---------|
| **PDF Engine** | [PDFKit](https://pdfkit.org/) | `^0.17.2` |

- Used for ID card generation and export functionality

---

## Rate Limiting & Caching

| Component | Technology | Details |
|-----------|-----------|---------|
| **Rate Limiter** | In-memory (`src/lib/rate-limit.ts`) | Expired-key pruning + map cap |
| **Live Updates** | `LiveSyncRefresher` | Visibility-aware polling |

- Server-side caching via `src/lib/cached-queries.ts`

---

## Form Handling & Validation

| Component | Technology | Version |
|-----------|-----------|---------|
| **Form Library** | [React Hook Form](https://react-hook-form.com/) | `^7.72.1` |
| **Schema Validation** | [Zod](https://zod.dev/) | `^4.3.6` |
| **RHF ↔ Zod Bridge** | [@hookform/resolvers](https://github.com/react-hook-form/resolvers) | `^5.2.2` |

---

## Manifest

- Web app manifest generated via `src/app/manifest.ts` (no Workbox service worker).

---

## Testing

| Layer | Technology | Version | Details |
|-------|-----------|---------|---------|
| **Unit / Integration** | [Vitest](https://vitest.dev/) | `^4.1.2` | Node environment, thread pool |
| **E2E** | [Playwright](https://playwright.dev/) | `^1.59.1` | Chromium, auto web-server spin-up |

- **Vitest:** `tests/**/*.test.ts`, path aliases via `@/`
- **Playwright:** `tests/e2e/`, dedicated test DB, auto-starts dev server on port `3100`

---

## Code Quality

| Tool | Technology | Details |
|------|-----------|---------|
| **Linter** | [ESLint](https://eslint.org/) `^9.0.0` | Flat config (`eslint.config.mjs`) |
| **ESLint Preset** | `eslint-config-next` | Core Web Vitals + TypeScript |
| **Transpiler** | [SWC](https://swc.rs/) | `@swc/core ^1.15.18` (via Next.js) |
| **Script Runner** | [tsx](https://github.com/privatenumber/tsx) | `^4.21.0` (for seed/scripts) |

---

## CI / CD

### GitHub Actions

| Workflow | Trigger | Jobs |
|----------|---------|------|
| **CI** (`ci.yml`) | Push to `main`/`dev`, PRs | Lint → Typecheck → Unit Tests → Build → Migration drift check |
| **E2E** | After `quality` job (when `tests/e2e/**/*.spec.ts` exists) | Playwright E2E with PostgreSQL 16 + `pgvector` service container |
| **Hosting** | Vercel | Auto-deploys from GitHub using `vercel.json` |

---

## Deployment & Infrastructure

| Component | Technology | Details |
|-----------|-----------|---------|
| **Hosting** | [Vercel](https://vercel.com/) | Serverless Next.js (`vercel.json`) |
| **Database** | [Supabase PostgreSQL](https://supabase.com/) | With `pgvector` extension |
| **Object Storage** | [Cloudflare R2](https://developers.cloudflare.com/r2/) | S3-compatible (`src/lib/r2.ts`) |
| **Monitoring** | [Sentry](https://sentry.io/) | Client, server & edge SDKs |
| **Local Dev** | Docker Compose | PostgreSQL 16 (`pgvector/pgvector:pg16`) |

### Docker Build

```
Stage 1 (deps)    → npm ci
Stage 2 (builder) → prisma generate + next build
Stage 3 (runner)  → Standalone server (non-root user)
```

- Health check at `/api/health` (pings DB)
- Exposes port `3000`

---

## Security

- **Content Security Policy** headers with per-environment tuning
- **X-Frame-Options:** `DENY`
- **X-Content-Type-Options:** `nosniff`
- **Referrer-Policy:** `strict-origin-when-cross-origin`
- **Permissions-Policy:** camera self-only, no mic/geo
- **RBAC** with role + permission model
- **Rate limiting** on API routes (in-memory with pruning & NAT-safe auth limits)
- **Environment validation** via `src/lib/env-validation.ts`
- Non-root Docker user (`nextjs:nodejs`)

---

## Operational Scripts

| Script | Command | Purpose |
|--------|---------|---------|
| DB Seed | `npm run db:seed` | Seed dev database |

---

## Project Structure

```
shackles_symposium/
├── .github/workflows/      # CI + Deploy pipelines
├── prisma/                  # Schema, migrations, seeds
├── public/                  # Static assets, PWA manifest
├── scripts/                 # Operational CLI scripts
├── src/
│   ├── app/                 # Next.js App Router (pages + API routes)
│   │   ├── (protected)/     # Auth-guarded routes
│   │   ├── admin/           # Admin dashboard
│   │   ├── api/             # REST API handlers
│   │   ├── staff/           # Staff management
│   │   └── ...              # Public pages (register, login, events, etc.)
│   ├── auth.ts              # NextAuth v5 config
│   ├── components/          # React components (common / features / ui)
│   ├── data/                # Static data files
│   ├── hooks/               # Custom React hooks
│   ├── lib/                 # Shared utilities, Prisma client, storage, email
│   ├── server/              # Server actions, services, email templates
│   └── types/               # TypeScript type definitions
├── tests/                   # Vitest unit + Playwright E2E tests
├── storage/                 # Local file storage (dev)
├── Dockerfile               # Multi-stage production build
├── docker-compose.yml       # Local dev & prod service (Postgres 16 + pgvector)
└── package.json
```
