-- A mailbox is read only by the person who connected it: the team member's
-- id, or 'holder' for the account holder (as business_linkedin_accounts).
ALTER TABLE "business_mailboxes" ADD COLUMN "person" TEXT NOT NULL DEFAULT 'holder';

-- How many mailboxes a plan's team may connect. Null: unlimited; 0: none.
ALTER TABLE "business_plans" ADD COLUMN "mailboxes_limit" INTEGER DEFAULT 3;
