-- « Envoyer une proposition »: the terms an offer letter usually states, all
-- optional, and who signs it (kept as sent, should the member leave).
ALTER TABLE "offer_letters"
  ADD COLUMN "hours" VARCHAR(200),
  ADD COLUMN "probation" VARCHAR(200),
  ADD COLUMN "paid_leave" VARCHAR(200),
  ADD COLUMN "benefits" TEXT,
  ADD COLUMN "signer_name" VARCHAR(200);
