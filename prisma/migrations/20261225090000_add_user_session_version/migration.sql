-- Add a per-user session version used to invalidate existing JWTs after
-- credential changes (for example password reset).
ALTER TABLE "User" ADD COLUMN "sessionVersion" INTEGER NOT NULL DEFAULT 0;
