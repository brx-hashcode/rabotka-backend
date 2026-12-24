-- Partner API: a worker's profile and portfolio read, in the activity log.
ALTER TYPE "PartnerApiCallKind" ADD VALUE IF NOT EXISTS 'WORKER_VIEW';
