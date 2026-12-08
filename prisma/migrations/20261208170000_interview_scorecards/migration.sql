-- « Grille d'entretien »: criteria per offer, and each member's 1–5 on them (ATS plan, item 6).

-- CreateTable
CREATE TABLE "offer_criteria" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "job_offer_id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "archived_at" TIMESTAMPTZ,

    CONSTRAINT "offer_criteria_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "criterion_ratings" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "business_id" UUID NOT NULL,
    "member_id" UUID NOT NULL,
    "criterion_id" UUID NOT NULL,
    "application_id" UUID,
    "external_application_id" UUID,
    "rating" INTEGER NOT NULL,
    "comment" TEXT,

    CONSTRAINT "criterion_ratings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "offer_criteria_job_offer_id_position_idx" ON "offer_criteria"("job_offer_id", "position");

-- CreateIndex
CREATE INDEX "criterion_ratings_application_id_idx" ON "criterion_ratings"("application_id");

-- CreateIndex
CREATE INDEX "criterion_ratings_external_application_id_idx" ON "criterion_ratings"("external_application_id");

-- CreateIndex
CREATE UNIQUE INDEX "criterion_ratings_member_id_criterion_id_application_id_key" ON "criterion_ratings"("member_id", "criterion_id", "application_id");

-- CreateIndex
CREATE UNIQUE INDEX "criterion_ratings_member_id_criterion_id_external_applicati_key" ON "criterion_ratings"("member_id", "criterion_id", "external_application_id");

-- AddForeignKey
ALTER TABLE "offer_criteria" ADD CONSTRAINT "offer_criteria_job_offer_id_fkey" FOREIGN KEY ("job_offer_id") REFERENCES "job_offers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "criterion_ratings" ADD CONSTRAINT "criterion_ratings_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "criterion_ratings" ADD CONSTRAINT "criterion_ratings_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "business_members"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "criterion_ratings" ADD CONSTRAINT "criterion_ratings_criterion_id_fkey" FOREIGN KEY ("criterion_id") REFERENCES "offer_criteria"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "criterion_ratings" ADD CONSTRAINT "criterion_ratings_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "criterion_ratings" ADD CONSTRAINT "criterion_ratings_external_application_id_fkey" FOREIGN KEY ("external_application_id") REFERENCES "external_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A rating is 1 to 5, on exactly one application (Rabotka or careers page).
ALTER TABLE "criterion_ratings" ADD CONSTRAINT "criterion_ratings_rating_check" CHECK ("rating" BETWEEN 1 AND 5);
ALTER TABLE "criterion_ratings" ADD CONSTRAINT "criterion_ratings_one_application_check" CHECK (("application_id" IS NULL) <> ("external_application_id" IS NULL));
