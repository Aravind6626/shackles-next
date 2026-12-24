-- Normalize existing Team.nameNormalized values to lowercase collapsed whitespace
-- to match normalizeTeamName() while preserving per-event uniqueness (eventId, nameNormalized).
UPDATE "Team"
SET "nameNormalized" = LOWER(REGEXP_REPLACE(BTRIM("nameNormalized"), '\s+', ' ', 'g'))
WHERE "nameNormalized" <> LOWER(REGEXP_REPLACE(BTRIM("nameNormalized"), '\s+', ' ', 'g'));
