-- « Photo de l'offre »: an offer's own image, on its careers page and on the
-- business's site. Null falls back to the careers page's cover.
ALTER TABLE "job_offers" ADD COLUMN "cover_url" TEXT;
