-- Drop multi-year archive and template columns from Event.
-- Keeps `year` for current-edition Shackles ID prefixes (e.g. SH26G001) and headings.
ALTER TABLE "Event" DROP CONSTRAINT IF EXISTS "Event_templateSourceId_fkey";
DROP INDEX IF EXISTS "Event_year_isArchived_isActive_idx";
DROP INDEX IF EXISTS "Event_year_isTemplate_idx";
ALTER TABLE "Event"
  DROP COLUMN IF EXISTS "isArchived",
  DROP COLUMN IF EXISTS "isTemplate",
  DROP COLUMN IF EXISTS "templateSourceId";
CREATE INDEX IF NOT EXISTS "Event_year_isActive_idx" ON "Event"("year", "isActive");
