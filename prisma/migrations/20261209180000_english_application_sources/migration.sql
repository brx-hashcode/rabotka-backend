-- Application sources in English (2026-12-09): the three French keys.
-- The careers site's old `?source=alerte` links redirect to `?source=alert`,
-- and the backend reads a late French key the same way (careers/referral.ts).
UPDATE "external_applications" SET "source" = 'alert' WHERE "source" = 'alerte';
UPDATE "external_applications" SET "source" = 'careers' WHERE "source" = 'carrieres';
UPDATE "external_applications" SET "source" = 'referral' WHERE "source" = 'cooptation';
