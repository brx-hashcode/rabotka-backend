-- The e-mail becomes the person's, like the number: a worker and an employer
-- account on one number share it. profiles.email stays as each profile's copy
-- and is no longer unique; people.email is.
BEGIN;

ALTER TABLE "people" ADD COLUMN "email" TEXT;

-- Each person takes the address of their first live profile that has one
-- (a second account was created without one until now).
UPDATE "people" pe
SET "email" = src."email"
FROM (
  SELECT DISTINCT ON ("person_id") "person_id", "email"
  FROM "profiles"
  WHERE "email" IS NOT NULL AND btrim("email") <> ''
  ORDER BY "person_id", ("deleted_at" IS NOT NULL), "created_at"
) src
WHERE src."person_id" = pe."id";

CREATE UNIQUE INDEX "people_email_key" ON "people"("email");

DROP INDEX "profiles_email_key";

-- Every profile carries its person's address.
UPDATE "profiles" p
SET "email" = pe."email"
FROM "people" pe
WHERE p."person_id" = pe."id"
  AND p."email" IS DISTINCT FROM pe."email"
  AND pe."email" IS NOT NULL;

COMMIT;
