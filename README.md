<div align="center">
  <h1>Shackles Symposium</h1>
  <p><strong>A Full-Stack Event Management Platform for College Symposiums</strong></p>
  <p>
    Registration • Payments • QR-Based Logistics • Team Management • Live Scoring • RAG Support Assistant
  </p>
</div>

---

## Tech Stack

| Component | Technology |
| --- | --- |
| Frontend & backend | Next.js (App Router) |
| Hosting | Vercel |
| ORM | Prisma |
| Database | Supabase PostgreSQL |
| Object storage | Cloudflare R2 |
| Authentication | Auth.js (NextAuth v5) |
| AI chatbot | Gemini API (`@google/genai`) |
| Vector search | PostgreSQL + `pgvector` |
| Email | Resend (SMTP/Nodemailer for testing & fallback) |
| CI/CD | GitHub Actions |
| Monitoring | Sentry |
| Source control | GitHub |

## Local Development

### 1. Environment Setup
```bash
cp .env.example .env.local
```
Set `SESSION_SECRET`, `AUTH_SECRET`, and (for the AI chatbot) `GEMINI_API_KEY`. Local dev defaults to `STORAGE_PROVIDER=local`.

### 2. Start Local PostgreSQL (`pgvector/pgvector:pg16`)
```bash
docker compose up -d db
```

### 3. Initialize Database & Seed
```bash
npm install
npx prisma migrate deploy
psql "postgresql://postgres:password@localhost:5436/shackles_symposium" -f prisma/sql/rag_init.sql
npx prisma db seed
```

### 4. Run the App
```bash
npm run dev
```
Visit `http://localhost:3000`.

## Deployment (Vercel + Supabase + Cloudflare R2)

See [DEPLOYMENT.md](./DEPLOYMENT.md).
