-- A careers-page CV scored on the offer without a model (« Sans IA »).
ALTER TABLE "external_applications" ADD COLUMN "cv_basic" JSONB;
ALTER TABLE "external_applications" ADD COLUMN "cv_basic_at" TIMESTAMPTZ;
ALTER TABLE "external_applications" ADD COLUMN "cv_basic_tries" INTEGER NOT NULL DEFAULT 0;
