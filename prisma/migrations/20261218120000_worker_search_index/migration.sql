-- « Trouver des profils » on Typesense: the sweep's stamp and the fingerprint
-- of the document it wrote. Null: the worker is (re)sent to the index.
ALTER TABLE "profiles" ADD COLUMN "search_indexed_at" TIMESTAMP(3);
ALTER TABLE "profiles" ADD COLUMN "search_hash" TEXT;
