# Security Documentation

## Overview

This document describes the security architecture and practices implemented in Shackles Symposium.

## Authentication (Auth.js v5)

### Session Management

The application uses **Auth.js v5** with **database sessions** for secure, stateless authentication.

**Key Points:**
- Sessions are stored in the PostgreSQL `Session` table (managed by `@auth/prisma-adapter`)
- Credentials provider: Email + password authentication via bcryptjs password hashing
- Session duration: 7 days with daily update checks
- HTTPOnly cookies prevent XSS attacks
- SameSite=Lax prevents CSRF attacks

**User Roles:**
- `APPLICANT`: Default role for new registrations
- `PARTICIPANT`: Active event participant
- `COORDINATOR`: Event coordinator/staff
- `ADMIN`: Full administrative access

### Protected Routes

**Middleware-based Protection** (`src/middleware.ts`):
- `/admin/*` → Requires ADMIN role
- `/(protected)/*` → Requires authentication

**Server Action Protection** (`src/server/actions/*`):
- Check session exists: `getSession()`
- Enforce admin role: `requireAdmin()`
- Enforce logged-in: `requireSession()`

**API Route Protection** (`src/app/api/*`):
- Check session via `getSession()`
- Return 401 if unauthorized
- Return 403 if insufficient permissions

### Password Security

- Passwords hashed with **bcryptjs** (10 salt rounds)
- Never store plaintext passwords
- Session secret: min 32 characters (enforce via Zod validation)
- Environment variable validation at app startup ensures SESSION_SECRET meets requirements

## Environment Variable Validation

All environment variables are validated at app startup using **Zod schemas** (`src/lib/env-validation.ts`).

**Validation Benefits:**
- Prevents app startup with missing critical configuration
- Type-safe access to environment variables
- Clear error messages for misconfiguration
- Automated checking in CI/CD pipelines

**Validated Variables:**
- **Core (Required):** DATABASE_URL, SESSION_SECRET, STORAGE_PROVIDER, NEXT_PUBLIC_APP_URL
- **Production (Required in production):** ACTIVE_YEAR, ACTIVE_PUBLIC_DOMAIN
- **Conditional (If enabled):** Cloudflare R2 credentials, Resend/SMTP settings
- **Optional (AI/RAG):** GEMINI_API_KEY (and optional model overrides)

## Rate Limiting

Rate limiting prevents abuse of sensitive endpoints using the in-memory limiter in `src/lib/rate-limit.ts` (with periodic expired-entry pruning and a max map size cap), suitable for a single-instance ~300-participant event.

### Implementation

- Auth/registration limits apply to mutations (`POST`, etc.) with campus-NAT-safe thresholds (60 req / 15 min per IP).
- `/api/chat` is publicly accessible for event questions and rate-limited (20 req / min per IP in the route handler).

## Input Validation

All API routes and server actions validate input using **Zod schemas**.

**Pattern:**
```typescript
const inputSchema = z.object({
  eventId: z.string().uuid(),
  action: z.enum(["create", "update", "delete"]),
});

const validationResult = inputSchema.safeParse(body);
if (!validationResult.success) {
  return NextResponse.json(
    { error: "Invalid input", details: validationResult.error.flatten() },
    { status: 400 }
  );
}
```

**Benefits:**
- Type-safe request handling
- Automatic validation errors
- Protection against injection attacks
- Clear error messages to clients

## Database Security

### Connection Pooling

Prevent connection exhaustion with PgBouncer connection pooling:

```
DATABASE_URL=postgresql://user:pass@host/db?pgbouncer=true&connection_limit=10&pool_timeout=30
```

### Soft Deletes / Archiving

- Old data is archived annually via `npm run archive:year:export`
- Stale records cleaned via `npm run db:cleanup` (removes records 2+ years old)
- No permanent deletion of user data without explicit archival first

### Audit Logging

- All registration changes logged to audit table
- Admin actions tracked by user and timestamp
- Export audits via `/api/admin/csv/audit/export`

## Data Privacy

### User Data Collection

- Required: Email, name, phone, college information
- Optional: Social links, accommodation preferences
- QR tokens generated for attendance tracking (revokable)

### Data Retention

- Current + 2 previous years retained
- Older data archived to cold storage
- Cleanup script removes orphaned records from archived years

### GDPR / Privacy Compliance

- Users can request account deletion (admin-initiated)
- Audit trail preserved for compliance
- Encryption in transit (HTTPS enforced in production)
- No third-party data sharing without consent

## Third-Party Services

### Pinecone (Vector Search)

- Optional: Enable with `PINECONE_API_KEY`
- Used for AI event recommendations only
- Not required for core functionality
- Events are embedded and uploaded on-demand

### Cloudflare R2 (File Storage)

- Production: Set `STORAGE_PROVIDER=r2`
- Alternative (local dev): `STORAGE_PROVIDER=local` (`storage/` directory)
- Credentials required: `R2_ACCOUNT_ID` (or `R2_ENDPOINT`), `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`
- Public base URL optional (for QR images in emails): `R2_PUBLIC_BASE_URL`

### SMTP (Email Sending)

- Used for account reset links and invitations
- Credentials: `SMTP_USER`, `SMTP_PASS`
- In development, reset links logged to console instead of sent
- TLS/STARTTLS configurable via `SMTP_SECURE`

## Deployment Security

### Environment Configuration

1. **Before Deployment:**
   - Run `npm run build` (validates TypeScript, auth, routes)
   - Set all required environment variables
   - Run database migrations: `npm run db:migrate:prod`
   - Seed admin user: `npm run db:seed`

2. **Validation:**
   - App startup automatically validates all env vars
   - Misconfigurations prevent server from starting
   - Clear error logs identify problems

3. **Secrets Management:**
   - Store SESSION_SECRET in secure vault (not in .env)
   - Rotate PINECONE_API_KEY periodically
   - Monitor database logs for unauthorized access

### Production Checklist

- [ ] `NODE_ENV=production` set
- [ ] `SESSION_SECRET` / `AUTH_SECRET` strong (32+ chars) and secret
- [ ] `pgvector` extension enabled and `prisma/sql/rag_init.sql` applied
- [ ] HTTPS enforced at reverse proxy
- [ ] CORS properly configured if serving API separately
- [ ] Regular backups of PostgreSQL database
- [ ] Monitoring alerts set up for failed authentications
- [ ] Audit logs monitored for suspicious activity

## Security Best Practices

### For Developers

1. **Use Session Wrapper:** Always use `getSession()` from `@/lib/session.ts`
2. **Validate All Input:** Add Zod schemas to new endpoints
3. **Apply Rate Limiting:** Use `createRateLimiter()` for sensitive endpoints
4. **Handle Errors Safely:** Never expose stack traces to clients in production
5. **Follow Architecture Boundaries:** Business logic in services, not routes

### For Admins

1. **Regular Backups:** Daily automated database backups to cold storage
2. **Audit Logs:** Review admin audit log monthly
3. **Access Control:** Limit ADMIN role grants to trusted users
4. **Environment Secrets:** Store in secure vault, rotate periodically
5. **Updates:** Keep dependencies updated, monitor security advisories

## Incident Response

### Suspected Breach

1. Immediately revoke compromised API keys
2. Force password reset for affected users
3. Review audit logs for unauthorized actions
4. Snapshot database and preserve for forensics
5. Notify affected users within 24 hours

### Rate Limit Abuse

- Automatic: Request rejected with 429 status
- Monitor: Check Redis rate limit metrics
- Manual: Admin can increase limits for legitimate high-volume users

## References

- [Auth.js Documentation](https://authjs.dev)
- [Zod Validation](https://zod.dev)
- [OWASP Top 10](https://owasp.org/www-project-top-ten/)
