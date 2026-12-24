-- Partner worker list and contact: calls in the activity log, the worker's
-- in-app notice, and one row per contact a partner app has taken.
ALTER TYPE "PartnerApiCallKind" ADD VALUE IF NOT EXISTS 'WORKERS_LIST';
ALTER TYPE "PartnerApiCallKind" ADD VALUE IF NOT EXISTS 'WORKER_CONTACT';
ALTER TYPE "ProfileNotificationType" ADD VALUE IF NOT EXISTS 'PARTNER_CONTACT_SHARED';

CREATE TABLE "partner_contact_reveals" (
    "id" UUID NOT NULL,
    "app_id" UUID NOT NULL,
    "profile_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "partner_contact_reveals_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "uq_partner_contact_reveal" ON "partner_contact_reveals"("app_id", "profile_id");
CREATE INDEX "idx_partner_contact_reveal_profile" ON "partner_contact_reveals"("profile_id");

ALTER TABLE "partner_contact_reveals" ADD CONSTRAINT "partner_contact_reveals_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "oauth_apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "partner_contact_reveals" ADD CONSTRAINT "partner_contact_reveals_profile_id_fkey" FOREIGN KEY ("profile_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
