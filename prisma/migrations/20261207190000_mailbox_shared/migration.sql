-- A mailbox shared with the team (« recrutement@… »): the account holder, the
-- Administrateurs and the Recruteurs read it too. Private unless its person shares it.
ALTER TABLE "business_mailboxes" ADD COLUMN "shared" BOOLEAN NOT NULL DEFAULT false;
