-- « Analyse de CV » reads mailboxes over IMAP (address + application
-- password) instead of Gmail OAuth. The OAuth columns stay until the Gmail
-- rows are revoked and deleted (scripts/retire-gmail-mailboxes.ts).
ALTER TYPE "MailProvider" ADD VALUE 'IMAP';

ALTER TABLE "business_mailboxes"
  ADD COLUMN "imap_host" TEXT,
  ADD COLUMN "imap_port" INTEGER,
  ADD COLUMN "secret_enc" TEXT,
  ALTER COLUMN "refresh_token_enc" DROP NOT NULL;
