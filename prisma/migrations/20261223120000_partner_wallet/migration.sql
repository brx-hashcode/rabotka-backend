-- Partner apps pay for what they use: a prepaid FCFA wallet per app, debited
-- per service (sign-in, OTP, identity check, worker contact), credited by an
-- admin. `balance` is the guarded total; `partner_wallet_entries` is the
-- append-only ledger behind it. `prices` holds per-app overrides of the global
-- `fees.partner_price_*` SystemConfig keys.

-- CreateEnum
CREATE TYPE "PartnerService" AS ENUM ('LOGIN', 'OTP', 'KYC', 'WORKER_CONTACT');

-- CreateEnum
CREATE TYPE "PartnerWalletEntryKind" AS ENUM ('TOP_UP', 'ADJUSTMENT', 'CHARGE', 'REFUND');

-- AlterTable
ALTER TABLE "oauth_apps" ADD COLUMN     "balance" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "prices" JSONB;

-- Debits are conditional (`balance >= price`); this is the backstop.
ALTER TABLE "oauth_apps" ADD CONSTRAINT "oauth_apps_balance_non_negative" CHECK ("balance" >= 0);

-- CreateTable
CREATE TABLE "partner_wallet_entries" (
    "id" UUID NOT NULL,
    "app_id" UUID NOT NULL,
    "kind" "PartnerWalletEntryKind" NOT NULL,
    "service" "PartnerService",
    "amount" DECIMAL(12,2) NOT NULL,
    "balance_after" DECIMAL(12,2) NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "reference_type" TEXT,
    "reference_id" TEXT,
    "note" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "partner_wallet_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "partner_wallet_entries_idempotency_key_key" ON "partner_wallet_entries"("idempotency_key");

-- CreateIndex
CREATE INDEX "idx_partner_wallet_entry_app_time" ON "partner_wallet_entries"("app_id", "created_at" DESC);

-- AddForeignKey
ALTER TABLE "partner_wallet_entries" ADD CONSTRAINT "partner_wallet_entries_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "oauth_apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partner_wallet_entries" ADD CONSTRAINT "partner_wallet_entries_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
