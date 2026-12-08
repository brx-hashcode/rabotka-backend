-- « Vérifier l'identité » of outside candidates (ATS plan, item 1, option A).

-- A business's check has no partner app.
ALTER TABLE "identity_checks" ALTER COLUMN "app_id" DROP NOT NULL;

ALTER TYPE "ProfileNotificationType" ADD VALUE IF NOT EXISTS 'CANDIDATE_IDENTITY_RESULT';

ALTER TABLE "business_plans" ADD COLUMN "identity_checks_per_period" INTEGER;
ALTER TABLE "business_subscriptions" ADD COLUMN "identity_checks_used" INTEGER NOT NULL DEFAULT 0;

CREATE TYPE "CandidateIdentityStatus" AS ENUM ('REQUESTED', 'VERIFIED', 'TO_REVIEW', 'NOT_VERIFIED');

CREATE TABLE "candidate_identity_requests" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "business_id" UUID NOT NULL,
    "external_application_id" UUID NOT NULL,
    "subscription_id" UUID,
    "status" "CandidateIdentityStatus" NOT NULL DEFAULT 'REQUESTED',
    "expires_at" TIMESTAMPTZ NOT NULL,
    "identity_check_id" UUID,
    "consent_requests" INTEGER NOT NULL DEFAULT 0,
    "last_consent_at" TIMESTAMPTZ,
    "decided_at" TIMESTAMPTZ,
    "outcome" TEXT,

    CONSTRAINT "candidate_identity_requests_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "candidate_identity_requests_identity_check_id_key" ON "candidate_identity_requests"("identity_check_id");
CREATE INDEX "idx_candidate_identity_application" ON "candidate_identity_requests"("external_application_id", "created_at");
CREATE INDEX "candidate_identity_requests_status_expires_at_idx" ON "candidate_identity_requests"("status", "expires_at");

ALTER TABLE "candidate_identity_requests" ADD CONSTRAINT "candidate_identity_requests_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "candidate_identity_requests" ADD CONSTRAINT "candidate_identity_requests_external_application_id_fkey" FOREIGN KEY ("external_application_id") REFERENCES "external_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "candidate_identity_requests" ADD CONSTRAINT "candidate_identity_requests_identity_check_id_fkey" FOREIGN KEY ("identity_check_id") REFERENCES "identity_checks"("id") ON DELETE SET NULL ON UPDATE CASCADE;
