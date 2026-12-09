-- « Rédaction à vérifier »: hints on careers-page applications, never a score.
CREATE TABLE "external_application_signals" (
  "external_application_id" UUID NOT NULL,
  "typing" JSONB NOT NULL DEFAULT '[]',
  "similar" JSONB NOT NULL DEFAULT '[]',
  "cv_reading" JSONB,
  "answer_readings" JSONB,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "checked_at" TIMESTAMPTZ,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "external_application_signals_pkey" PRIMARY KEY ("external_application_id")
);

CREATE INDEX "idx_external_application_signals_due" ON "external_application_signals"("checked_at", "created_at");

ALTER TABLE "external_application_signals" ADD CONSTRAINT "external_application_signals_external_application_id_fkey"
  FOREIGN KEY ("external_application_id") REFERENCES "external_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;
