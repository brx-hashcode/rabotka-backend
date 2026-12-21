-- « Demander une démo »: job title and company size become optional
-- (four required fields: name, work e-mail, phone, company).
ALTER TABLE "demo_requests" ALTER COLUMN "job_title" DROP NOT NULL;
ALTER TABLE "demo_requests" ALTER COLUMN "company_size" DROP NOT NULL;
