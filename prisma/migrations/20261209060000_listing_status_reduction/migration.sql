CREATE TYPE "ListingStatus_new" AS ENUM ('DRAFT', 'OPEN', 'FILLED', 'CLOSED', 'CANCELLED');

ALTER TABLE "replacement_listing" ALTER COLUMN "status" DROP DEFAULT;

ALTER TABLE "replacement_listing"
  ALTER COLUMN "status" TYPE "ListingStatus_new"
  USING (
    CASE "status"::text
      WHEN 'IN_DISCUSSION' THEN 'OPEN'
      WHEN 'FULL' THEN 'OPEN'
      WHEN 'CLOSED_NO_CANDIDATE' THEN 'CLOSED'
      ELSE "status"::text
    END
  )::"ListingStatus_new";

DROP TYPE "ListingStatus";

ALTER TYPE "ListingStatus_new" RENAME TO "ListingStatus";

ALTER TABLE "replacement_listing" ALTER COLUMN "status" SET DEFAULT 'DRAFT';
