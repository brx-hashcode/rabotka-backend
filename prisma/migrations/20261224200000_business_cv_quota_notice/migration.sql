-- The business is told once when few of its CVs to analyse are left, and once
-- when none are.
ALTER TABLE "business_subscriptions" ADD COLUMN "cv_notice_level" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "business_subscriptions" ADD COLUMN "cv_notice_at" TIMESTAMPTZ;

ALTER TYPE "ProfileNotificationType" ADD VALUE IF NOT EXISTS 'BUSINESS_CV_QUOTA';
