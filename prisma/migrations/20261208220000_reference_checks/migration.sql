-- CreateEnum
CREATE TYPE "ReferenceStatus" AS ENUM ('REQUESTED', 'ANSWERED', 'DECLINED', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ReferenceRehire" AS ENUM ('YES', 'MAYBE', 'NO');

-- AlterEnum
ALTER TYPE "ProfileNotificationType" ADD VALUE 'REFERENCE_ANSWERED';

-- CreateTable
CREATE TABLE "reference_requests" (
    "id" UUID NOT NULL,
    "external_application_id" UUID NOT NULL,
    "count" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "reference_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "candidate_references" (
    "id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "relationship" TEXT NOT NULL,
    "company" TEXT,
    "status" "ReferenceStatus" NOT NULL DEFAULT 'REQUESTED',
    "rehire" "ReferenceRehire",
    "answers" JSONB,
    "answered_at" TIMESTAMP(3),
    "reminded_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "candidate_references_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "reference_requests_external_application_id_key" ON "reference_requests"("external_application_id");

-- CreateIndex
CREATE INDEX "candidate_references_request_id_idx" ON "candidate_references"("request_id");

-- CreateIndex
CREATE INDEX "idx_candidate_references_due" ON "candidate_references"("status", "expires_at");

-- AddForeignKey
ALTER TABLE "reference_requests" ADD CONSTRAINT "reference_requests_external_application_id_fkey" FOREIGN KEY ("external_application_id") REFERENCES "external_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "candidate_references" ADD CONSTRAINT "candidate_references_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "reference_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A request asks for 1 to 3 referees.
ALTER TABLE "reference_requests" ADD CONSTRAINT "reference_requests_count_check" CHECK ("count" BETWEEN 1 AND 3);
