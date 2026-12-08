-- CreateEnum
CREATE TYPE "OfferLetterStatus" AS ENUM ('SENT', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'CANCELLED');

-- AlterEnum
ALTER TYPE "ProfileNotificationType" ADD VALUE 'OFFER_LETTER_ANSWERED';

-- CreateTable
CREATE TABLE "offer_letters" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "business_id" UUID NOT NULL,
    "external_application_id" UUID NOT NULL,
    "position" VARCHAR(200) NOT NULL,
    "contract_type" "EmploymentType" NOT NULL,
    "start_date" DATE,
    "amount" DECIMAL(12,2),
    "currency" VARCHAR(3) NOT NULL,
    "payment_flow" "PaymentFlow",
    "conditions" TEXT,
    "language" VARCHAR(2) NOT NULL,
    "status" "OfferLetterStatus" NOT NULL DEFAULT 'SENT',
    "expires_at" TIMESTAMPTZ NOT NULL,
    "answered_at" TIMESTAMPTZ,
    "answer_ip" VARCHAR(45),
    "answer_message" TEXT,

    CONSTRAINT "offer_letters_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_offer_letters_application" ON "offer_letters"("external_application_id", "created_at");

-- CreateIndex
CREATE INDEX "offer_letters_status_expires_at_idx" ON "offer_letters"("status", "expires_at");

-- AddForeignKey
ALTER TABLE "offer_letters" ADD CONSTRAINT "offer_letters_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "offer_letters" ADD CONSTRAINT "offer_letters_external_application_id_fkey" FOREIGN KEY ("external_application_id") REFERENCES "external_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- One proposition waiting per application, whatever two clicks do.
CREATE UNIQUE INDEX "uq_offer_letters_one_sent" ON "offer_letters"("external_application_id") WHERE "status" = 'SENT';
