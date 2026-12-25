# Deployment Guide: Shackles Symposium

Deployed on **Vercel** with **Supabase PostgreSQL (+ `pgvector`)**, **Cloudflare R2** object storage, **Resend** email (SMTP fallback), **Gemini API** RAG chat, and **Sentry** monitoring.

## 1. Supabase PostgreSQL Setup
1. Create a Supabase project.
2. In **Database → Extensions**, enable **`vector`** (`pgvector`).
3. Copy both connection strings:
   - **Transaction pooler** → `DATABASE_URL` (append `?pgbouncer=true`).
   - **Direct connection** → `DIRECT_DATABASE_URL`.
4. Run migrations and initialize the RAG schema (or use `npm run db:setup:prod`):
   ```bash
   npx prisma migrate deploy
   npm run rag:init
   ```
   Both steps are idempotent and are also executed automatically by production Vercel builds via `scripts/vercel-prepare-db.mjs`, so production never serves the app against a database missing the RAG tables/columns. Preview and development deployments skip this step so they cannot mutate the production database.

## 2. Cloudflare R2 Setup
1. Create an R2 bucket in Cloudflare Dashboard.
2. Generate an R2 API token with **Object Read & Write** permissions for that bucket.
3. Optional: enable a public `r2.dev` subdomain or custom domain for `R2_PUBLIC_BASE_URL` (used to embed QR images in payment-verification emails).
4. Set in Vercel:
   - `STORAGE_PROVIDER=r2`
   - `R2_ACCOUNT_ID` (or `R2_ENDPOINT`)
   - `R2_BUCKET`
   - `R2_ACCESS_KEY_ID`
   - `R2_SECRET_ACCESS_KEY`
   - `R2_PUBLIC_BASE_URL` *(optional)*

## 3. Vercel Deployment
1. Import the GitHub repository in Vercel (framework auto-detected via [vercel.json](./vercel.json)).
2. Configure environment variables:
   - `NEXT_PUBLIC_APP_URL` & `ACTIVE_PUBLIC_DOMAIN`
   - `ACTIVE_YEAR` (e.g. `2026`)
   - `DATABASE_URL` & `DIRECT_DATABASE_URL`
   - `SESSION_SECRET` & `AUTH_SECRET` (identical random 32+ char secret)
   - `STORAGE_PROVIDER=r2` and `R2_*` keys above
   - `RESEND_API_KEY` & `RESEND_FROM_EMAIL` (optional `SMTP_*` fallback)
   - `GEMINI_API_KEY`
   - `NEXT_PUBLIC_SENTRY_DSN`, `SENTRY_DSN`, `SENTRY_ORG`, `SENTRY_PROJECT`, `SENTRY_AUTH_TOKEN` *(optional)*
3. Deploy - `vercel.json` runs `npx prisma generate`, applies database migrations and the RAG schema during production builds only, and then runs `next build`.
