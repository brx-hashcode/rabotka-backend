-- CreateEnum
CREATE TYPE "InterviewPracticeStatus" AS ENUM ('IN_PROGRESS', 'DONE');

-- AlterEnum
ALTER TYPE "PaymentType" ADD VALUE 'INTERVIEW_PRACTICE';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "WalletTransactionType" ADD VALUE 'INTERVIEW_PRACTICE_DEBIT';
ALTER TYPE "WalletTransactionType" ADD VALUE 'INTERVIEW_PRACTICE_PAYMENT';

-- AlterEnum
ALTER TYPE "PaymentRequestType" ADD VALUE 'INTERVIEW_PRACTICE';

-- AlterEnum
ALTER TYPE "InvoiceReason" ADD VALUE 'INTERVIEW_PRACTICE';

-- AlterTable
ALTER TABLE "payments" ALTER COLUMN "profile_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "payment_requests" ADD COLUMN     "interview_id" UUID,
ADD COLUMN     "payer_email" TEXT,
ALTER COLUMN "profile_id" DROP NOT NULL;

-- CreateTable
CREATE TABLE "interview_practices" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "interview_id" UUID NOT NULL,
    "status" "InterviewPracticeStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "language" VARCHAR(2) NOT NULL,
    "questions" JSONB NOT NULL,
    "debrief" JSONB,
    "score" INTEGER,
    "finished_at" TIMESTAMPTZ,
    "debrief_attempts" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "interview_practices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "interview_practice_answers" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "practice_id" UUID NOT NULL,
    "index" INTEGER NOT NULL,
    "transcript" TEXT NOT NULL,
    "seconds" INTEGER NOT NULL,

    CONSTRAINT "interview_practice_answers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "interview_practice_purchases" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "interview_id" UUID NOT NULL,
    "payment_request_id" UUID,
    "amount" DECIMAL(10,2) NOT NULL,
    "method" "PaymentMethod" NOT NULL,

    CONSTRAINT "interview_practice_purchases_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_interview_practice_interview" ON "interview_practices"("interview_id", "created_at");

-- CreateIndex
CREATE INDEX "idx_interview_practice_status" ON "interview_practices"("status");

-- CreateIndex
CREATE UNIQUE INDEX "interview_practice_answers_practice_id_index_key" ON "interview_practice_answers"("practice_id", "index");

-- CreateIndex
CREATE UNIQUE INDEX "interview_practice_purchases_payment_request_id_key" ON "interview_practice_purchases"("payment_request_id");

-- CreateIndex
CREATE INDEX "idx_interview_practice_purchase_interview" ON "interview_practice_purchases"("interview_id");

-- CreateIndex
CREATE INDEX "idx_payment_request_interview" ON "payment_requests"("interview_id");

-- AddForeignKey
ALTER TABLE "payment_requests" ADD CONSTRAINT "payment_requests_interview_id_fkey" FOREIGN KEY ("interview_id") REFERENCES "interviews"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "interview_practices" ADD CONSTRAINT "interview_practices_interview_id_fkey" FOREIGN KEY ("interview_id") REFERENCES "interviews"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "interview_practice_answers" ADD CONSTRAINT "interview_practice_answers_practice_id_fkey" FOREIGN KEY ("practice_id") REFERENCES "interview_practices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "interview_practice_purchases" ADD CONSTRAINT "interview_practice_purchases_interview_id_fkey" FOREIGN KEY ("interview_id") REFERENCES "interviews"("id") ON DELETE CASCADE ON UPDATE CASCADE;
