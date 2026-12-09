-- « Nombre de personnes » becomes optional on business offers (2026-12-09):
-- null = no set number of posts, the offer stays open until it is closed.
ALTER TABLE "job_offers" ALTER COLUMN "quantity" DROP NOT NULL;
