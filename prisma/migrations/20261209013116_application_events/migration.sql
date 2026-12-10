-- CreateEnum
CREATE TYPE "ApplicationActor" AS ENUM ('PRACTICE', 'CANDIDATE', 'PLATFORM', 'SYSTEM');

-- CreateTable
CREATE TABLE "application_event" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "fromStatus" "ApplicationStatus",
    "toStatus" "ApplicationStatus" NOT NULL,
    "actor" "ApplicationActor" NOT NULL,
    "decisionSource" "DecisionSource",
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "application_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "application_event_applicationId_createdAt_idx" ON "application_event"("applicationId", "createdAt");

-- AddForeignKey
ALTER TABLE "application_event" ADD CONSTRAINT "application_event_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "application"("id") ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO "application_event" ("id", "applicationId", "fromStatus", "toStatus", "actor", "decisionSource", "reason", "createdAt")
SELECT
    'backfill-open-' || a."id",
    a."id",
    NULL,
    'PENDING'::"ApplicationStatus",
    'CANDIDATE'::"ApplicationActor",
    NULL,
    NULL,
    a."createdAt"
FROM "application" a;

INSERT INTO "application_event" ("id", "applicationId", "fromStatus", "toStatus", "actor", "decisionSource", "reason", "createdAt")
SELECT
    'backfill-final-' || a."id",
    a."id",
    'PENDING'::"ApplicationStatus",
    a."status",
    CASE
        WHEN a."status" = 'SHORTLISTED' THEN 'PRACTICE'::"ApplicationActor"
        WHEN a."decisionSource" = 'CANDIDATE_WITHDREW' THEN 'CANDIDATE'::"ApplicationActor"
        WHEN a."decisionSource" = 'SYSTEM' THEN 'SYSTEM'::"ApplicationActor"
        WHEN a."status" = 'REJECTED' AND a."rejectionReason" IN (
            'Another candidate was selected for this listing',
            'This listing was cancelled',
            'This listing is no longer online'
        ) THEN 'PLATFORM'::"ApplicationActor"
        ELSE 'PRACTICE'::"ApplicationActor"
    END,
    a."decisionSource",
    COALESCE(a."rejectionReason", a."withdrawnReason"),
    COALESCE(a."respondedAt", a."updatedAt")
FROM "application" a
WHERE a."status" <> 'PENDING';
