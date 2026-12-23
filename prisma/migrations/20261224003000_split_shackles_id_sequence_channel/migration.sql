-- Split ShacklesIdSequence by channel (ONLINE vs ON_SPOT) so on-spot IDs (500+)
-- never jump the online sequence counter.
ALTER TABLE "ShacklesIdSequence"
  ADD COLUMN IF NOT EXISTS "channel" TEXT NOT NULL DEFAULT 'ONLINE';

DROP INDEX IF EXISTS "ShacklesIdSequence_year_registrationType_key";
CREATE UNIQUE INDEX IF NOT EXISTS "ShacklesIdSequence_year_registrationType_channel_key"
  ON "ShacklesIdSequence"("year", "registrationType", "channel");
