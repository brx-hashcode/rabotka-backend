-- A candidate imported from a spreadsheet has no CV until one is added.
ALTER TABLE "external_applications" ALTER COLUMN "cv_file_name" DROP NOT NULL;
ALTER TABLE "external_applications" ALTER COLUMN "cv_mime_type" DROP NOT NULL;
ALTER TABLE "external_applications" ALTER COLUMN "cv_size_bytes" DROP NOT NULL;
