-- A contract's pay (CDI, CDD, stage…) is per month or per year: the
-- per-task, hour and day rhythms are a mission's.
ALTER TYPE "PaymentFlow" ADD VALUE IF NOT EXISTS 'YEARLY';
