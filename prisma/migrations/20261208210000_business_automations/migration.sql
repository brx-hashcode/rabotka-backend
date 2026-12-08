-- AlterEnum
ALTER TYPE "RejectionSource" ADD VALUE 'AUTO_KNOCKOUT';

-- AlterEnum
ALTER TYPE "ProfileNotificationType" ADD VALUE 'APPLICATIONS_WAITING';

-- AlterTable
ALTER TABLE "job_offers" ADD COLUMN     "auto_refuse_days" INTEGER,
ADD COLUMN     "auto_refuse_message" TEXT;

-- AlterTable
ALTER TABLE "businesses" ADD COLUMN     "shortlist_message" TEXT,
ADD COLUMN     "waiting_reminder" BOOLEAN NOT NULL DEFAULT false;

-- An automatic refusal leaves the team at least 3 days to step in.
ALTER TABLE "job_offers" ADD CONSTRAINT "job_offers_auto_refuse_days_check" CHECK ("auto_refuse_days" IS NULL OR "auto_refuse_days" BETWEEN 3 AND 60);
