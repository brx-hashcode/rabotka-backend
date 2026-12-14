-- WhatsApp Business numbers a business linked (Meta coexistence) to import the
-- CVs it receives, and the files received: references to Meta's copy only.

ALTER TABLE "business_plans" ADD COLUMN "whatsapp_numbers_limit" INTEGER DEFAULT 1;

CREATE TABLE "business_whatsapp_numbers" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "business_id" UUID NOT NULL,
    "connected_by_profile_id" UUID NOT NULL,
    "person" TEXT NOT NULL DEFAULT 'holder',
    "shared" BOOLEAN NOT NULL DEFAULT false,
    "waba_id" TEXT NOT NULL,
    "phone_number_id" TEXT NOT NULL,
    "display_phone" TEXT NOT NULL,
    "verified_name" TEXT,
    "token_enc" TEXT NOT NULL,
    "expired_at" TIMESTAMP(3),
    "disconnected_at" TIMESTAMP(3),
    "last_used_at" TIMESTAMP(3),
    CONSTRAINT "business_whatsapp_numbers_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "business_whatsapp_numbers_phone_number_id_key" ON "business_whatsapp_numbers"("phone_number_id");
CREATE INDEX "business_whatsapp_numbers_business_id_idx" ON "business_whatsapp_numbers"("business_id");
CREATE INDEX "business_whatsapp_numbers_waba_id_idx" ON "business_whatsapp_numbers"("waba_id");
ALTER TABLE "business_whatsapp_numbers" ADD CONSTRAINT "business_whatsapp_numbers_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "whatsapp_cv_files" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "number_id" UUID NOT NULL,
    "wamid" TEXT NOT NULL,
    "media_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "mime" TEXT,
    "filename" TEXT,
    "caption" TEXT,
    "sender_name" TEXT,
    "received_at" TIMESTAMP(3) NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "imported_at" TIMESTAMP(3),
    CONSTRAINT "whatsapp_cv_files_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "whatsapp_cv_files_wamid_key" ON "whatsapp_cv_files"("wamid");
CREATE INDEX "whatsapp_cv_files_number_id_received_at_idx" ON "whatsapp_cv_files"("number_id", "received_at");
CREATE INDEX "whatsapp_cv_files_expires_at_idx" ON "whatsapp_cv_files"("expires_at");
ALTER TABLE "whatsapp_cv_files" ADD CONSTRAINT "whatsapp_cv_files_number_id_fkey" FOREIGN KEY ("number_id") REFERENCES "business_whatsapp_numbers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
