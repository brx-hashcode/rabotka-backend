-- AlterTable
ALTER TABLE "reference_requests" ADD COLUMN     "questions" TEXT[] DEFAULT ARRAY[]::TEXT[];
