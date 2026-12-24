-- QR sign-in is approved by a phone already signed in to the admin: the
-- separate phone pairing (and its token cookie) is gone.
ALTER TABLE "users" DROP COLUMN "phone_paired_at",
DROP COLUMN "phone_name";
