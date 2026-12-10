-- CreateEnum
CREATE TYPE "ApplicationCommand" AS ENUM ('LEGACY', 'SUBMIT', 'SHORTLIST', 'ACCEPT', 'REJECT', 'WITHDRAW', 'REOPEN', 'CANCEL_WITHDRAWAL', 'CANCEL_PLACEMENT', 'REJECTED_BY_PLACEMENT', 'REACTIVATED', 'LISTING_ENDED', 'ACCOUNT_ERASED');

-- CreateEnum
CREATE TYPE "PlacementStatus" AS ENUM ('ACTIVE', 'CANCELLED');

-- AlterTable
ALTER TABLE "application_event"
  ADD COLUMN "command" "ApplicationCommand",
  ADD COLUMN "commandId" TEXT,
  ADD COLUMN "payload" JSONB,
  ADD COLUMN "version" INTEGER;

UPDATE "application_event"
SET "command" = 'LEGACY',
    "commandId" = 'legacy-' || "id";

UPDATE "application_event" e
SET "version" = ranked."rank"
FROM (
  SELECT "id",
         row_number() OVER (
           PARTITION BY "applicationId"
           ORDER BY "createdAt", "id"
         ) AS "rank"
  FROM "application_event"
) ranked
WHERE e."id" = ranked."id";

ALTER TABLE "application_event"
  ALTER COLUMN "command" SET NOT NULL,
  ALTER COLUMN "commandId" SET NOT NULL,
  ALTER COLUMN "version" SET NOT NULL;

-- AlterTable
ALTER TABLE "replacement_listing"
  ADD COLUMN "cancelledAt" TIMESTAMP(3),
  ADD COLUMN "closedAt" TIMESTAMP(3);

UPDATE "replacement_listing"
SET "closedAt" = "updatedAt"
WHERE "status" IN ('CLOSED', 'CLOSED_NO_CANDIDATE');

UPDATE "replacement_listing"
SET "cancelledAt" = "updatedAt"
WHERE "status" = 'CANCELLED';

-- CreateTable
CREATE TABLE "placement" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "listingId" TEXT NOT NULL,
    "status" "PlacementStatus" NOT NULL DEFAULT 'ACTIVE',
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelledAt" TIMESTAMP(3),
    "cancelReason" TEXT,

    CONSTRAINT "placement_pkey" PRIMARY KEY ("id")
);

INSERT INTO "placement" ("id", "applicationId", "listingId", "status", "acceptedAt")
SELECT 'placement-' || a."id", a."id", a."listingId", 'ACTIVE', COALESCE(a."respondedAt", a."updatedAt")
FROM "application" a
WHERE a."status" = 'ACCEPTED';

UPDATE "replacement_listing" rl
SET "closedAt" = rl."updatedAt"
WHERE rl."status" = 'FILLED'
  AND NOT EXISTS (
    SELECT 1 FROM "placement" p WHERE p."listingId" = rl."id"
  );

-- CreateIndex
CREATE UNIQUE INDEX "placement_applicationId_key" ON "placement"("applicationId");

-- CreateIndex
CREATE INDEX "placement_listingId_status_idx" ON "placement"("listingId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "application_event_commandId_key" ON "application_event"("commandId");

-- CreateIndex
CREATE UNIQUE INDEX "application_event_applicationId_version_key" ON "application_event"("applicationId", "version");

-- AddForeignKey
ALTER TABLE "placement" ADD CONSTRAINT "placement_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "application"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "placement" ADD CONSTRAINT "placement_listingId_fkey" FOREIGN KEY ("listingId") REFERENCES "replacement_listing"("id") ON DELETE CASCADE ON UPDATE CASCADE;
