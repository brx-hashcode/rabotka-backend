-- Where the pay page sends a partner back after a wallet top-up.
ALTER TABLE "payment_requests" ADD COLUMN "return_url" TEXT;
