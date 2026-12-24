-- Partner OTP service: its calls in the partner activity log.
ALTER TYPE "PartnerApiCallKind" ADD VALUE IF NOT EXISTS 'OTP_SEND';
ALTER TYPE "PartnerApiCallKind" ADD VALUE IF NOT EXISTS 'OTP_VERIFY';
