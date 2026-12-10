-- AlterEnum
ALTER TYPE "JobOfferStatus" ADD VALUE 'PENDING_APPROVAL';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ProfileNotificationType" ADD VALUE 'OFFER_APPROVAL_REQUESTED';
ALTER TYPE "ProfileNotificationType" ADD VALUE 'OFFER_APPROVAL_DECIDED';

-- AlterEnum
ALTER TYPE "OfferQuestionKind" ADD VALUE 'VOICE';

-- AlterTable
ALTER TABLE "job_offers" ADD COLUMN     "approved_at" TIMESTAMPTZ,
ADD COLUMN     "created_by_member_id" UUID,
ADD COLUMN     "hiring_manager_member_id" UUID,
ADD COLUMN     "refusal_reason" TEXT,
ADD COLUMN     "refused_at" TIMESTAMPTZ;

-- AlterTable
ALTER TABLE "businesses" ADD COLUMN     "offers_need_approval" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "answer_files" ADD COLUMN     "transcribe_attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "transcribed_at" TIMESTAMPTZ;

-- AddForeignKey
ALTER TABLE "job_offers" ADD CONSTRAINT "job_offers_created_by_member_id_fkey" FOREIGN KEY ("created_by_member_id") REFERENCES "business_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "job_offers" ADD CONSTRAINT "job_offers_hiring_manager_member_id_fkey" FOREIGN KEY ("hiring_manager_member_id") REFERENCES "business_members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
