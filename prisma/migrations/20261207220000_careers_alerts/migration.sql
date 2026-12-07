-- « Recevoir les nouvelles offres » on a careers page (double opt-in, one digest a day).
CREATE TABLE "careers_alerts" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "business_id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "category_id" UUID,
    "confirmed_at" TIMESTAMPTZ,
    "confirm_sent_at" TIMESTAMPTZ,
    "last_sent_at" TIMESTAMPTZ,

    CONSTRAINT "careers_alerts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "careers_alerts_business_id_email_key" ON "careers_alerts"("business_id", "email");
CREATE INDEX "careers_alerts_confirmed_at_idx" ON "careers_alerts"("confirmed_at");

ALTER TABLE "careers_alerts" ADD CONSTRAINT "careers_alerts_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "careers_alerts" ADD CONSTRAINT "careers_alerts_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "job_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;
