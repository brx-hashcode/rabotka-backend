-- The outside candidate's status page: they may withdraw their application.
ALTER TYPE "ExternalApplicationStatus" ADD VALUE IF NOT EXISTS 'WITHDRAWN';
ALTER TYPE "ProfileNotificationType" ADD VALUE IF NOT EXISTS 'APPLICATION_WITHDRAWN';
ALTER TABLE "external_applications" ADD COLUMN "withdrawn_at" TIMESTAMPTZ;
