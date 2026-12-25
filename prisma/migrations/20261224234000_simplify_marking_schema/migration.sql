-- Simplify marking & scoring from 5 tables to 2 (EventRubric + EventScore).
-- This migration is non-destructive:
--   1. Every legacy row is archived verbatim as JSONB in "LegacyMarkingBackup".
--   2. Existing rubrics and team marks are migrated into the new tables.
--   3. Legacy tables are dropped only after both steps succeed.
-- If any step fails, PostgreSQL rolls the whole migration back.

-- 1. Archive legacy data -----------------------------------------------------

CREATE TABLE "LegacyMarkingBackup" (
    "id" TEXT NOT NULL,
    "table_name" TEXT NOT NULL,
    "row_id" TEXT NOT NULL,
    "row_data" JSONB NOT NULL,
    "archived_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LegacyMarkingBackup_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "LegacyMarkingBackup_table_name_idx" ON "LegacyMarkingBackup"("table_name");

INSERT INTO "LegacyMarkingBackup" ("id", "table_name", "row_id", "row_data", "archived_at")
SELECT 'MarkingCriteria:' || mc."id", 'MarkingCriteria', mc."id", to_jsonb(mc), CURRENT_TIMESTAMP
FROM "MarkingCriteria" mc;

INSERT INTO "LegacyMarkingBackup" ("id", "table_name", "row_id", "row_data", "archived_at")
SELECT 'CriteriaComponent:' || cc."id", 'CriteriaComponent', cc."id", to_jsonb(cc), CURRENT_TIMESTAMP
FROM "CriteriaComponent" cc;

INSERT INTO "LegacyMarkingBackup" ("id", "table_name", "row_id", "row_data", "archived_at")
SELECT 'TeamMark:' || tm."id", 'TeamMark', tm."id", to_jsonb(tm), CURRENT_TIMESTAMP
FROM "TeamMark" tm;

INSERT INTO "LegacyMarkingBackup" ("id", "table_name", "row_id", "row_data", "archived_at")
SELECT 'ComponentMark:' || cm."id", 'ComponentMark', cm."id", to_jsonb(cm), CURRENT_TIMESTAMP
FROM "ComponentMark" cm;

INSERT INTO "LegacyMarkingBackup" ("id", "table_name", "row_id", "row_data", "archived_at")
SELECT 'JudgeMarking:' || jm."id", 'JudgeMarking', jm."id", to_jsonb(jm), CURRENT_TIMESTAMP
FROM "JudgeMarking" jm;

-- 2. Create new tables -------------------------------------------------------

CREATE TABLE "EventRubric" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT 'Scoring Rubric',
    "numberOfJudges" INTEGER NOT NULL DEFAULT 1,
    "maxTotalMarks" INTEGER NOT NULL DEFAULT 100,
    "criteria" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventRubric_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "EventScore" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "rubricId" TEXT NOT NULL,
    "teamId" TEXT,
    "userId" TEXT,
    "scores" JSONB NOT NULL,
    "totalScore" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "notes" TEXT,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventScore_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EventRubric_eventId_key" ON "EventRubric"("eventId");
CREATE INDEX "EventRubric_eventId_idx" ON "EventRubric"("eventId");

CREATE UNIQUE INDEX "EventScore_eventId_teamId_key" ON "EventScore"("eventId", "teamId");
CREATE UNIQUE INDEX "EventScore_eventId_userId_key" ON "EventScore"("eventId", "userId");
CREATE INDEX "EventScore_eventId_totalScore_idx" ON "EventScore"("eventId", "totalScore");

ALTER TABLE "EventRubric" ADD CONSTRAINT "EventRubric_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EventScore" ADD CONSTRAINT "EventScore_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EventScore" ADD CONSTRAINT "EventScore_rubricId_fkey" FOREIGN KEY ("rubricId") REFERENCES "EventRubric"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EventScore" ADD CONSTRAINT "EventScore_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EventScore" ADD CONSTRAINT "EventScore_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 3. Backfill new tables from legacy data -----------------------------------

INSERT INTO "EventRubric" (
    "id",
    "eventId",
    "title",
    "numberOfJudges",
    "maxTotalMarks",
    "criteria",
    "createdAt",
    "updatedAt"
)
SELECT
    mc."id",
    mc."eventId",
    COALESCE(NULLIF(BTRIM(mc."name"), ''), 'Scoring Rubric'),
    GREATEST(mc."numberOfJudges", 1),
    GREATEST(mc."maxMarks", 0),
    COALESCE(components.criteria, '[]'::jsonb),
    mc."createdAt",
    mc."updatedAt"
FROM "MarkingCriteria" mc
LEFT JOIN LATERAL (
    SELECT jsonb_agg(
        jsonb_build_object(
            'id', cc."id",
            'name', cc."name",
            'maxMarks', GREATEST(cc."maxMarksForComponent", 1)
        )
        ORDER BY cc."order" ASC, cc."createdAt" ASC
    ) AS criteria
    FROM "CriteriaComponent" cc
    WHERE cc."markingCriteriaId" = mc."id"
) components ON TRUE;

INSERT INTO "EventScore" (
    "id",
    "eventId",
    "rubricId",
    "teamId",
    "userId",
    "scores",
    "totalScore",
    "notes",
    "updatedBy",
    "createdAt",
    "updatedAt"
)
SELECT
    tm."id",
    mc."eventId",
    tm."markingCriteriaId",
    tm."teamId",
    NULL,
    COALESCE(score_map.scores, '{}'::jsonb),
    COALESCE(tm."totalMarks", 0),
    legacy_notes.notes,
    tm."submittedBy",
    tm."createdAt",
    tm."updatedAt"
FROM "TeamMark" tm
JOIN "MarkingCriteria" mc ON mc."id" = tm."markingCriteriaId"
LEFT JOIN LATERAL (
    -- Preserve the legacy averaged component marks by materializing each
    -- criterion's average across the configured judge count.
    SELECT jsonb_object_agg(
        cc."id",
        to_jsonb(
            array_fill(
                ROUND(cm."averageMarks", 2),
                ARRAY[GREATEST(mc."numberOfJudges", 1)]
            )
        )
    ) AS scores
    FROM "ComponentMark" cm
    JOIN "CriteriaComponent" cc ON cc."id" = cm."componentId"
    WHERE cm."teamMarkId" = tm."id"
      AND cm."judgeCount" > 0
) score_map ON TRUE
LEFT JOIN LATERAL (
    SELECT string_agg(DISTINCT NULLIF(BTRIM(jm."judgeNotes"), ''), E'\n') AS notes
    FROM "JudgeMarking" jm
    WHERE jm."teamId" = tm."teamId"
      AND jm."markingCriteriaId" = tm."markingCriteriaId"
) legacy_notes ON TRUE;

-- 4. Drop legacy tables only after successful archival + backfill -----------

DROP TABLE "JudgeMarking";
DROP TABLE "ComponentMark";
DROP TABLE "TeamMark";
DROP TABLE "CriteriaComponent";
DROP TABLE "MarkingCriteria";
