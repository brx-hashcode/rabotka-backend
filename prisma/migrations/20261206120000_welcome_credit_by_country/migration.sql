-- Welcome credit per country, and a record of every number it was paid to.

-- 1. Numbers already welcomed. Kept after a purge (the person row goes, this
--    stays), so the same number signed up again is not credited twice.
--    SHA-256 of the E.164 number, as WalletService computes it.
CREATE TABLE "welcome_credit_claims" (
    "phone_sha256" VARCHAR(64) NOT NULL,
    "granted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "welcome_credit_claims_pkey" PRIMARY KEY ("phone_sha256")
);

INSERT INTO "welcome_credit_claims" ("phone_sha256", "granted_at")
SELECT encode(sha256(convert_to("phone", 'UTF8')), 'hex'), "welcome_credit_granted_at"
FROM "people"
WHERE "welcome_credit_granted_at" IS NOT NULL
ON CONFLICT DO NOTHING;

-- 2. The two global amounts become one table per country, seeded with the
--    amounts the admin had set, for the countries Rabotka Business is open in.
--    A country absent from the table gets no credit.
INSERT INTO "system_configs" ("id", "key", "value", "category", "label", "is_secret", "updated_at")
SELECT
    gen_random_uuid(),
    'fees.welcome_credits_by_country',
    (
        SELECT jsonb_object_agg(c, jsonb_build_object('worker', v.w, 'employer', v.e))::text
        FROM unnest(ARRAY['CG', 'CD', 'CM', 'GA', 'BJ', 'CI', 'SN', 'SL', 'KE', 'UG', 'RW', 'ZM', 'MZ']) AS c,
             (
                 SELECT
                     COALESCE((SELECT round("value"::numeric)::int FROM "system_configs" WHERE "key" = 'fees.welcome_credit_worker'), 100) AS w,
                     COALESCE((SELECT round("value"::numeric)::int FROM "system_configs" WHERE "key" = 'fees.welcome_credit_employer'), 500) AS e
             ) AS v
    ),
    'FEES'::"ConfigCategory",
    'Crédit de bienvenue par pays (XAF)',
    false,
    CURRENT_TIMESTAMP
ON CONFLICT ("key") DO NOTHING;

DELETE FROM "system_configs"
WHERE "key" IN ('fees.welcome_credit_worker', 'fees.welcome_credit_employer');
