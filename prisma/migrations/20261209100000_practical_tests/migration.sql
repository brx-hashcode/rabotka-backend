-- CreateEnum
CREATE TYPE "TestAttemptStatus" AS ENUM ('SENT', 'STARTED', 'SUBMITTED', 'EXPIRED', 'CANCELLED');

-- AlterEnum
ALTER TYPE "ProfileNotificationType" ADD VALUE 'TEST_SUBMITTED';

-- AlterTable
ALTER TABLE "business_plans" ADD COLUMN     "tests_per_period" INTEGER;

-- AlterTable
ALTER TABLE "business_subscriptions" ADD COLUMN     "tests_used" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "offer_tests" (
    "id" UUID NOT NULL,
    "job_offer_id" UUID NOT NULL,
    "questions" JSONB NOT NULL,
    "time_limit_minutes" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "offer_tests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "test_attempts" (
    "id" UUID NOT NULL,
    "external_application_id" UUID NOT NULL,
    "questions" JSONB NOT NULL,
    "time_limit_minutes" INTEGER,
    "status" "TestAttemptStatus" NOT NULL DEFAULT 'SENT',
    "subscription_id" UUID,
    "sent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "started_at" TIMESTAMP(3),
    "deadline_at" TIMESTAMP(3),
    "submitted_at" TIMESTAMP(3),
    "answers" JSONB,
    "score" INTEGER,
    "points" INTEGER,
    "max_points" INTEGER,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "test_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "offer_tests_job_offer_id_key" ON "offer_tests"("job_offer_id");

-- CreateIndex
CREATE UNIQUE INDEX "test_attempts_external_application_id_key" ON "test_attempts"("external_application_id");

-- CreateIndex
CREATE INDEX "idx_test_attempts_due" ON "test_attempts"("status", "expires_at");

-- AddForeignKey
ALTER TABLE "offer_tests" ADD CONSTRAINT "offer_tests_job_offer_id_fkey" FOREIGN KEY ("job_offer_id") REFERENCES "job_offers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "test_attempts" ADD CONSTRAINT "test_attempts_external_application_id_fkey" FOREIGN KEY ("external_application_id") REFERENCES "external_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;
