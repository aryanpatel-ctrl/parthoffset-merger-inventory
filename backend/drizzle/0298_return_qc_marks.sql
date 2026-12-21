-- Return QC (owner 2026-12-14, the final flow): a job worker's inward is checked on its process's QC template, each
-- parameter marked Pass or Defect, as an in-house step's IPQC; the marks are kept on the inward
ALTER TABLE "job_work_inwards" ADD COLUMN "qc_marks" jsonb;--> statement-breakpoint
ALTER TABLE "job_work_inwards" ADD CONSTRAINT "job_work_inwards_qc_marks" CHECK ("qc_marks" is null or jsonb_typeof("qc_marks") = 'array');
