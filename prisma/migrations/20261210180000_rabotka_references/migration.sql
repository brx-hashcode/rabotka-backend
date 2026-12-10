-- « Demander des références » for Rabotka applicants too: a request belongs
-- to a careers-page application or to a Rabotka one, never both.
ALTER TABLE "reference_requests" ALTER COLUMN "external_application_id" DROP NOT NULL;
ALTER TABLE "reference_requests" ADD COLUMN "application_id" UUID;

CREATE UNIQUE INDEX "reference_requests_application_id_key" ON "reference_requests"("application_id");

ALTER TABLE "reference_requests" ADD CONSTRAINT "reference_requests_application_id_fkey"
  FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "reference_requests" ADD CONSTRAINT "reference_requests_one_application"
  CHECK (num_nonnulls("external_application_id", "application_id") = 1);

-- Told in the app: « Références demandées ».
ALTER TYPE "ProfileNotificationType" ADD VALUE 'REFERENCES_ASKED';
