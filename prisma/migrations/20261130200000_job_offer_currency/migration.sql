-- The currency an offer's pay is in: its organisation's country's (dollars in
-- the DRC), set when it is published. Every offer before this was typed in
-- FCFA, so they keep XAF.
ALTER TABLE "job_offers" ADD COLUMN "currency" VARCHAR(3) NOT NULL DEFAULT 'XAF';
