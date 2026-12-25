# Security Documentation

This document describes the security controls implemented in Shackles Symposium.
Keep it in sync with code changes to auth, authorization, uploads, rate limiting,
CSV handling, and the AI/RAG subsystem.

## Authentication and Sessions

- **Auth.js v5** with the Prisma adapter and **database sessions**.
- Credentials provider uses email + password; passwords are hashed with **bcryptjs**.
- Session cookies are `HttpOnly` and `SameSite=Lax`.
- `src/lib/session.ts` (`getSession`) re-reads the `User` row for every server
  request and rejects tokens whose user was deleted or whose persisted role or
  `sessionVersion` no longer matches the token. Password resets, role changes,
  and staff deletion bump `sessionVersion` / delete sessions so stale tokens stop
  working immediately.
- Edge middleware uses `src/auth.config.ts` only for coarse route gating. Every
  sensitive page, server action, and API route independently enforces
  authentication and authorization on the server.

### Roles and event-scoped authorization

- `ADMIN`: full administrative access.
- `COORDINATOR` / `VOLUNTEER`: staff roles limited to explicitly assigned
  events and the permissions in `src/lib/permissions.ts`.
- `PARTICIPANT` / `APPLICANT`: end-user roles with no administrative access.

Server code checks event staff assignments through `checkEventStaff` /
`requireEventStaff` (and the registration/marking helpers in `src/lib/session.ts`).
Scanner, attendance, kit issuance, marking, registration management, and paper
submission management all verify both role and assignment to the specific event.
Server actions authenticate through `executeSafeAction` (or explicit session
helpers) and validate input before database writes.

## Input Validation, Uploads, and CSV Handling

- API routes and server actions validate input with **Zod** schemas and bounded
  string lengths. Prisma and internal error details are not returned to clients.
- Upload endpoints check `Content-Length` early and enforce per-file size limits
  before buffering:
  - Payment proofs: max **4 MB**, image magic-byte validation.
  - Paper submissions: max **10 MB** abstracts / **30 MB** presentations, document
    magic-byte validation against the declared extension (PDF/OLE/ZIP), and
    authority is limited to the team leader.
  - File paths are generated server-side; signed/served file routes restrict
    access and downloads use an allowlisted storage host.
- Failed uploads clean up stored files, and replaced/deleted records remove their
  local or R2 objects.
- CSV imports are capped at **2 MB**, **2,000 data rows**, and 5,000 characters
  per field (`src/lib/csv.ts`). CSV exports escape cells that could be
  interpreted as spreadsheet formulas by prefixing them with `'`.
- Registration windows are evaluated server-side from `src/lib/registration-window.ts`
  and enforced in registration APIs, pages, and on-spot flows.
- Registration pricing is resolved server-side from `src/lib/pricing.ts`
  (GENERAL ₹299, WORKSHOP ₹199, COMBO ₹449); client-submitted amounts are not
  trusted.

## Rate Limiting

Rate limiting uses shared **PostgreSQL-backed buckets** (`RateLimitBucket`,
migration `20261225091000_add_rate_limit_bucket`, `src/lib/rate-limit.ts`) so
limits hold across serverless instances.

- Bucket identifiers (IPs, accounts, tokens) are hashed before storage.
- Mutations use both IP and account/user-scoped buckets where relevant.
- Client IP extraction honors `RATE_LIMIT_TRUST_PROXY` and validates forwarded
  addresses; untrusted headers cannot be used to evade IP limits.
- When the shared store is unavailable, sensitive limiters **fail closed**
  (configurable `failureMode: "open"` only for non-sensitive cases).
- Login, password reset, contact, registration, uploads, chat, publishing
  selection results, exports, and admin import actions are rate-limited.

## AI / RAG Security and Correctness

- Verified knowledge sources live under `knowledge/` with a manifest and are
  chunked, embedded with Gemini (`gemini-embedding-001`, 768 dims, task types
  `RETRIEVAL_DOCUMENT` / `RETRIEVAL_QUERY`), and stored in PostgreSQL using
  `pgvector` (`rule_chunks`, defined in `prisma/sql/rag_init.sql`).
- Ingestion validates all documents before replacing data, runs transactionally,
  deactivates removed/disabled sources, and logs per-document results.
- Retrieval applies event/general filtering and returns citations from stored
  metadata; answers are grounded in retrieved organizer-verified content.
- The chat API emits NDJSON (`state`, `delta`, `sources`, `error`), validates
  request size, and rate-limits by IP and user.
- Conversation history is restored only from a server-signed history token
  (`src/server/services/ai/conversation-token.ts`); clients cannot inject
  arbitrary prior assistant turns.
- Structured data in answers comes only from reliable `Event`, `Team`, and
  `EventRegistration` queries via `structured-data.service.ts`; the model never
  generates or executes SQL.
- Database schema setup is explicit and cross-platform:
  - `npm run rag:init` applies `prisma/sql/rag_init.sql` transactionally using
    `DIRECT_DATABASE_URL || DATABASE_URL`.
  - Production deployments run `prisma migrate deploy` + RAG schema init via
    `scripts/vercel-prepare-db.mjs` (guarded to production builds) or
    `npm run db:setup:prod`.
  - CI supplies `DIRECT_DATABASE_URL` and runs `npm run rag:init`.

## Database Safety

- Migrations are additive/backup-safe. The marking migration
  `20261224234000_simplify_marking_schema` archives legacy marking rows
  verbatim into `LegacyMarkingBackup` (JSONB), backfills `EventRubric` /
  `EventScore`, and only then drops legacy tables inside the migration
  transaction.
- The marking schema, session versioning, and rate-limit bucket migrations
  require `DATABASE_URL` (and `DIRECT_DATABASE_URL` for migrations/schema init).
- Admin audit logging records sensitive administrative actions; attendance CSV
  export and abstract ZIP download are restricted to admins and assigned
  coordinators and rate-limited.
- Year-based archival and cleanup scripts remain the supported way to remove
  data outside the active retention window.

## Storage and Email

- **Cloudflare R2** (`STORAGE_PROVIDER=r2`) in production; local `storage/`
  directory for development. R2 credentials are required only when R2 is
  enabled.
- **Email** via Resend/SMTP configuration. In development, reset links may be
  logged instead of sent.
- Storage host allowlists prevent server-side request forgery when proxying
  files from configured object storage.
- Secrets (`SESSION_SECRET` / `AUTH_SECRET`, database URLs, Gemini key, R2 keys,
  SMTP credentials) must be supplied through the deployment environment or a
  secret manager and never committed.

## Environment Validation

Environment variables are validated at startup (`src/lib/env-validation.ts`).
Required and production-sensitive settings (database URLs, session secret,
active year/domain, storage provider) fail fast when missing or malformed.
Optional integrations (Gemini/RAG, R2, email) are validated when enabled.

## Deployment Checklist

- [ ] `NODE_ENV=production` set
- [ ] Strong `SESSION_SECRET` / `AUTH_SECRET` (32+ chars)
- [ ] `DATABASE_URL` and `DIRECT_DATABASE_URL` configured
- [ ] `npm run db:migrate:prod` (or `db:setup:prod`) applied; `pgvector` enabled
- [ ] `npm run rag:init` applied and knowledge ingested/validated
- [ ] `RATE_LIMIT_STORE=postgres` (default outside tests) and
      `RATE_LIMIT_TRUST_PROXY` set to match the hosting proxy topology
- [ ] HTTPS enforced at the reverse proxy
- [ ] Regular PostgreSQL backups and audit-log monitoring configured
- [ ] `npm test -- --run`, `npm run lint`, and `npx tsc --noEmit` pass in CI
- [ ] All new files (knowledge, scripts, migrations, tests, QR assets) committed

## Incident Response

1. Revoke exposed API/storage keys and rotate `SESSION_SECRET`/`AUTH_SECRET`
   (invalidates sessions).
2. Force password resets for affected accounts (`sessionVersion` bump revokes
   outstanding tokens).
3. Review `AuditLog` entries for unauthorized admin actions.
4. Preserve database/backups for forensics before cleanup.
5. Notify affected participants and organizers as required.

## References

- [Auth.js Documentation](https://authjs.dev)
- [Zod Validation](https://zod.dev)
- [OWASP Top 10](https://owasp.org/www-project-top-ten/)
