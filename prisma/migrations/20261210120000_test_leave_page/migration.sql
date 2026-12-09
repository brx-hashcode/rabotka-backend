-- « Test pratique »: leaving the page counts, and the second time ends the test.
CREATE TYPE "TestEndReason" AS ENUM ('SUBMITTED', 'TIME_UP', 'LEFT_PAGE');

ALTER TABLE "test_attempts"
  ADD COLUMN "left_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "end_reason" "TestEndReason";
