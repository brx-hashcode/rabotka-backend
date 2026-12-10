-- « Test pratique » for Rabotka applicants too: a test belongs to a careers-page
-- application or to a Rabotka one, never both.
ALTER TABLE "test_attempts" ALTER COLUMN "external_application_id" DROP NOT NULL;
ALTER TABLE "test_attempts" ADD COLUMN "application_id" UUID;

CREATE UNIQUE INDEX "test_attempts_application_id_key" ON "test_attempts"("application_id");

ALTER TABLE "test_attempts" ADD CONSTRAINT "test_attempts_application_id_fkey"
  FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "test_attempts" ADD CONSTRAINT "test_attempts_one_application"
  CHECK (num_nonnulls("external_application_id", "application_id") = 1);

-- Told in the app: « Test pratique ».
ALTER TYPE "ProfileNotificationType" ADD VALUE 'TEST_RECEIVED';
