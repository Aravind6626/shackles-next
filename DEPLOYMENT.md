# Deployment Guide: Shackles Symposium

This application runs as a single Next.js container backed by PostgreSQL 16 with `pgvector` (used for both Prisma models and the RAG event chatbot).

## Prerequisites
- **Docker** & **Docker Compose** installed on the server.
- **OpenSSL** installed (for generating secrets).
- A domain name (recommended for HTTPS).

## Quick Start (Docker Compose)

1. **Clone the repository**:
   ```bash
   git clone <your-repo-url>
   cd shackles-next
   ```

2. **Configure environment variables**:
   ```bash
   cp .env.example .env
   openssl rand -base64 32  # Use for SESSION_SECRET and AUTH_SECRET
   ```

3. **Start PostgreSQL + App**:
   ```bash
   docker compose --profile production up --build -d
   ```

4. **Apply migrations & initialize RAG table**:
   ```bash
   docker exec -it shackles-app npx prisma migrate deploy
   docker exec -i shackles-local-db psql -U postgres -d shackles_symposium < prisma/sql/rag_init.sql
   ```

## Architecture
- **App (`shackles-app`)**: Next.js standalone server (handles web UI, API routes, inline QR generation, CSV exports, and RAG chat).
- **Database (`shackles-local-db`)**: PostgreSQL 16 with `pgvector`.

## Key Configuration
| Variable | Description |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string (`postgresql://postgres:password@db:5432/shackles_symposium`). |
| `NEXTAUTH_URL` / `NEXT_PUBLIC_APP_URL` | Public URL of the app. |
| `SESSION_SECRET` / `AUTH_SECRET` | Random secret (minimum 32 characters). |
| `STORAGE_PROVIDER` | `digitalocean` (DO Spaces) or `local`. |
| `RESEND_API_KEY` / `SMTP_*` | Resend is used in production; SMTP (Nodemailer) is used for testing and fallback. |
| `GEMINI_API_KEY` | Google Gemini API key for the event RAG chatbot. |

## Production Notes

### SSL / HTTPS
Put a reverse proxy (e.g., **Caddy** or **Nginx**) in front of port `3000`:
```caddy
shackles.yourdomain.com {
    reverse_proxy localhost:3000
}
```

### Backups
```bash
docker exec shackles-local-db pg_dumpall -U postgres > backup.sql
```

### Updates
```bash
git pull
docker compose --profile production up --build -d
docker exec -it shackles-app npx prisma migrate deploy
```
