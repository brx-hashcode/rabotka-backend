-- A partner app tops its prepaid wallet up with a mobile-money payment link.
ALTER TYPE "PaymentRequestType" ADD VALUE 'PARTNER_WALLET_TOP_UP';

ALTER TABLE "payment_requests" ADD COLUMN "oauth_app_id" UUID;

CREATE INDEX "idx_payment_request_oauth_app" ON "payment_requests"("oauth_app_id");

ALTER TABLE "payment_requests" ADD CONSTRAINT "payment_requests_oauth_app_id_fkey"
  FOREIGN KEY ("oauth_app_id") REFERENCES "oauth_apps"("id") ON DELETE SET NULL ON UPDATE CASCADE;
