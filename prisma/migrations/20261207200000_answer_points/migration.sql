-- Points on an offer's questions, and the answers score of each application.
ALTER TABLE "offer_questions" ADD COLUMN "scoring" JSONB;

ALTER TABLE "application_answers" ADD COLUMN "points" INTEGER;
ALTER TABLE "application_answers" ADD COLUMN "max_points" INTEGER;

ALTER TABLE "applications" ADD COLUMN "answers_score" INTEGER;
ALTER TABLE "external_applications" ADD COLUMN "answers_score" INTEGER;
