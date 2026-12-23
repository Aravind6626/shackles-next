<div align="center">
  <h1>Shackles Symposium</h1>
  <p><strong>A Full-Stack Event Management Platform for College Symposiums</strong></p>
  <p>
    Registration • Payments • QR-Based Logistics • Team Management • Live Scoring • RAG Support Assistant
  </p>
</div>

---

## Overview

**Shackles Symposium** is a Next.js full-stack web application designed to manage the end-to-end lifecycle of a college symposium (~300 participants): online & on-spot registrations, payment verification, QR passes, team management, abstract/paper submissions, judging & scoring, accommodation, admin dashboards, and an event-scoped RAG chatbot.

## Architecture & Tech Stack

- **App Framework:** Next.js (App Router, standalone output), React 19, TypeScript, Tailwind CSS v4
- **Auth & RBAC:** NextAuth.js v5 (JWT + Credentials) with a single TypeScript role-permission map (`src/lib/permissions.ts`)
- **Database & RAG:** PostgreSQL 16 with `pgvector` (`pgvector/pgvector:pg16`) via Prisma ORM (plus `rule_chunks` for semantic event rule retrieval)
- **AI Chatbot:** Google Gemini (`@google/genai`) with embeddings retrieval restricted strictly to Shackles Symposium questions
- **QR & Documents:** Inline PNG QR generation (`qrcode`), PDFKit ID card export, CSV import/export
- **Email:** Hybrid transport — Resend in production with Nodemailer/SMTP for testing and fallback
- **Storage:** DigitalOcean Spaces (S3-compatible) in production, local `storage/` directory in development
- **Rate Limiting:** In-memory sliding/fixed-window limiter with expired-entry pruning (`src/lib/rate-limit.ts`)
- **Live Updates:** Visibility-aware polling (`LiveSyncRefresher`)
- **Testing & CI:** Vitest, Playwright, GitHub Actions

## Local Development

### Prerequisites
- Node.js `20.x`
- Docker & Docker Compose (for local PostgreSQL + `pgvector`)

### 1. Environment Setup
```bash
cp .env.example .env.local
```
Configure `SESSION_SECRET`, `AUTH_SECRET`, and (for the AI chatbot) `GEMINI_API_KEY`.

### 2. Start PostgreSQL (`pgvector/pgvector:pg16`)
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

## Deployment

The app deploys as a single Docker container (`Dockerfile`) plus a managed PostgreSQL 16 database with `pgvector`. See [DEPLOYMENT.md](./DEPLOYMENT.md) and [app.yaml](./app.yaml).

## Testing

```bash
npm test          # Vitest unit & integration tests
npm run test:e2e  # Playwright E2E tests
npm run lint      # ESLint
npx tsc --noEmit  # Typecheck
```
