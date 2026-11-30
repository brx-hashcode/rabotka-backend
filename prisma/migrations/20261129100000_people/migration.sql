-- The person behind a WhatsApp number. Until now one number was one profile
-- (profiles.phone was unique); a person may now hold one WORKER and one
-- non-business EMPLOYER profile on the same number, and switch between them.
-- Each existing profile becomes its own person (people.id = profiles.id), so
-- nothing changes until someone adds a second account.
-- All or nothing.
BEGIN;

-- The number as `toE164` writes it (src/modules/whatsapp/contracts/address.ts):
-- no `whatsapp:` prefix, no spaces, dots, brackets or dashes, `00` → `+`.
CREATE TEMP TABLE "person_phone" ON COMMIT DROP AS
SELECT
  p."id",
  CASE
    WHEN v LIKE '00%' THEN '+' || substr(v, 3)
    WHEN v LIKE '+%' THEN v
    ELSE '+' || v
  END AS "phone"
FROM (
  SELECT "id",
    regexp_replace(
      regexp_replace(btrim("phone"), '^whatsapp:', '', 'i'),
      '[[:space:] ().\-‐‑‒–—―]', '', 'g'
    ) AS v
  FROM "profiles"
) p;

-- Two profiles whose numbers are the same once written alike would become one
-- person; stop here and list them rather than merge accounts silently.
DO $$
DECLARE
  clash TEXT;
BEGIN
  SELECT string_agg("phone", ', ') INTO clash
  FROM (SELECT "phone" FROM "person_phone" GROUP BY "phone" HAVING count(*) > 1) c;
  IF clash IS NOT NULL THEN
    RAISE EXCEPTION 'people: profiles share a number once normalised: %', clash;
  END IF;
END $$;

CREATE TABLE "people" (
  "id" UUID NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  "phone" TEXT NOT NULL,
  "is_business" BOOLEAN NOT NULL DEFAULT false,
  "active_profile_id" UUID,
  "welcome_credit_granted_at" TIMESTAMP(3),
  CONSTRAINT "people_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "people_phone_key" ON "people"("phone");
-- Target of the composite FK below.
CREATE UNIQUE INDEX "people_id_is_business_key" ON "people"("id", "is_business");

-- One person per profile, the profile's own id; the welcome credit carried
-- over from the profile that already had it.
INSERT INTO "people" ("id", "created_at", "updated_at", "phone", "is_business", "active_profile_id", "welcome_credit_granted_at")
SELECT
  p."id",
  p."created_at",
  CURRENT_TIMESTAMP,
  pp."phone",
  p."is_business",
  p."id",
  CASE WHEN p."whatsapp_activation_bonus_granted" THEN COALESCE(p."activated_at", p."created_at") END
FROM "profiles" p
JOIN "person_phone" pp ON pp."id" = p."id";

ALTER TABLE "profiles" ADD COLUMN "person_id" UUID;
UPDATE "profiles" SET "person_id" = "id";
ALTER TABLE "profiles" ALTER COLUMN "person_id" SET NOT NULL;
ALTER TABLE "profiles"
  ADD CONSTRAINT "profiles_person_id_fkey"
  FOREIGN KEY ("person_id") REFERENCES "people"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "idx_profile_person" ON "profiles"("person_id");

-- A business person and its profile agree on being a business: a business
-- profile can only join a business person, and a worker or an individual
-- employer never joins one (is_business is set at creation only).
ALTER TABLE "profiles"
  ADD CONSTRAINT "profiles_person_is_business_fkey"
  FOREIGN KEY ("person_id", "is_business") REFERENCES "people"("id", "is_business") ON DELETE RESTRICT ON UPDATE CASCADE;
-- ...and holds that one profile only.
CREATE UNIQUE INDEX "profiles_one_per_business_person" ON "profiles"("person_id") WHERE "is_business";
-- At most one live profile of each type per person: a worker and an employer.
CREATE UNIQUE INDEX "profiles_person_type_live" ON "profiles"("person_id", "profile_type") WHERE "deleted_at" IS NULL;

-- The number is now the person's; profiles keep a copy, still indexed
-- (idx_profile_phone).
DROP INDEX "profiles_phone_key";

COMMIT;
