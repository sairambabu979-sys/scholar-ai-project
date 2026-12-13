-- New users start with no timezone instead of "UTC"; the web app saves the browser's zone on
-- first visit. Existing rows are left unchanged (a saved "UTC" may be a deliberate choice).

-- AlterTable
ALTER TABLE "users" ALTER COLUMN "timezone" DROP DEFAULT;
