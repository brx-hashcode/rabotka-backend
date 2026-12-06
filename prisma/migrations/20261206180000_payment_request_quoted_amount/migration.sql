-- A wallet top-up chosen in the payer's own currency: the amount charged as is.
ALTER TABLE "payment_requests"
  ADD COLUMN "quoted_currency" VARCHAR(3),
  ADD COLUMN "quoted_amount" DECIMAL(14,2);
