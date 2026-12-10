-- AlterTable
ALTER TABLE "cv_screening_resumes" ADD COLUMN     "search_indexed_at" TIMESTAMPTZ;

-- CreateIndex
CREATE INDEX "idx_cv_screening_resume_search_indexed" ON "cv_screening_resumes"("search_indexed_at");
