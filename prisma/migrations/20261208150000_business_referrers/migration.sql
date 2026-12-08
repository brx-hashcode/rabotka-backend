-- « Cooptation »: employees who bring candidates with a personal link (ATS plan, item 4).

CREATE TABLE "business_referrers" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "business_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "archived_at" TIMESTAMPTZ,

    CONSTRAINT "business_referrers_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "business_referrers_code_key" ON "business_referrers"("code");
CREATE INDEX "business_referrers_business_id_idx" ON "business_referrers"("business_id");

ALTER TABLE "business_referrers" ADD CONSTRAINT "business_referrers_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "external_applications" ADD COLUMN "referrer_id" UUID;
CREATE INDEX "external_applications_referrer_id_idx" ON "external_applications"("referrer_id");
ALTER TABLE "external_applications" ADD CONSTRAINT "external_applications_referrer_id_fkey" FOREIGN KEY ("referrer_id") REFERENCES "business_referrers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
