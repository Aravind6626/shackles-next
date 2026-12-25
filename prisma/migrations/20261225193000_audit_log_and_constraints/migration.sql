-- Persist admin audit logs in PostgreSQL so they survive serverless execution on Vercel.
CREATE TABLE IF NOT EXISTS "AdminAuditLog" (
  "id" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "actorEmail" TEXT,
  "target" TEXT,
  "status" TEXT NOT NULL DEFAULT 'SUCCESS',
  "details" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AdminAuditLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "AdminAuditLog_createdAt_idx" ON "AdminAuditLog"("createdAt");
CREATE INDEX IF NOT EXISTS "AdminAuditLog_action_createdAt_idx" ON "AdminAuditLog"("action", "createdAt");
CREATE INDEX IF NOT EXISTS "AdminAuditLog_actorId_createdAt_idx" ON "AdminAuditLog"("actorId", "createdAt");

-- Enforce unique phone numbers at the database layer.
CREATE UNIQUE INDEX IF NOT EXISTS "User_phone_key" ON "User"("phone");

-- Copy any legacy allDay=true values into isAllDay before dropping the duplicate column.
UPDATE "Event" SET "isAllDay" = true WHERE "allDay" = true AND "isAllDay" = false;
ALTER TABLE "Event" DROP COLUMN IF EXISTS "allDay";

-- Cascade deletes on TeamInvite.team and EventStaffAssignment.user.
ALTER TABLE "TeamInvite" DROP CONSTRAINT IF EXISTS "TeamInvite_teamId_fkey";
ALTER TABLE "TeamInvite"
  ADD CONSTRAINT "TeamInvite_teamId_fkey"
  FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "EventStaffAssignment" DROP CONSTRAINT IF EXISTS "EventStaffAssignment_userId_fkey";
ALTER TABLE "EventStaffAssignment"
  ADD CONSTRAINT "EventStaffAssignment_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
