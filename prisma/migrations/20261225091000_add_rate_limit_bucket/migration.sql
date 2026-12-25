-- Shared rate-limit counters used by API routes and server actions.
-- Rows are keyed by a hashed limiter key and expire via reset_at.
CREATE TABLE "RateLimitBucket" (
    "key" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "reset_at" TIMESTAMP(3) NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RateLimitBucket_pkey" PRIMARY KEY ("key")
);

CREATE INDEX "RateLimitBucket_reset_at_idx" ON "RateLimitBucket"("reset_at");
