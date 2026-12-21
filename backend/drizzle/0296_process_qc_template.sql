-- The process's QC (owner 2026-12-14, the final flow: "the QC template is linked with the process"): the Process Master
-- chooses the QC template (an in-process check list of that process) its QC reads; whether QC may send pieces to rework;
-- where it runs (ask on each job, always in house, always at a job worker); and whether accepted output may go to the
-- next step in part batches (off: only once the step is completed, the document's Option A)
ALTER TABLE "operation_requirements" ADD COLUMN "qc_template_id" uuid;--> statement-breakpoint
ALTER TABLE "operation_requirements" ADD COLUMN "rework_allowed" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "operation_requirements" ADD COLUMN "execution" text DEFAULT 'ask' NOT NULL;--> statement-breakpoint
ALTER TABLE "operation_requirements" ADD COLUMN "partial_transfer" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "operation_requirements" ADD CONSTRAINT "operation_requirements_execution" CHECK ("execution" in ('ask', 'internal', 'external'));--> statement-breakpoint
ALTER TABLE "operation_requirements" ADD CONSTRAINT "operation_requirements_qc_template_fk" FOREIGN KEY ("tenant_id", "qc_template_id") REFERENCES "qc_check_lists"("tenant_id", "id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_requirements_qc_template_fk_idx" ON "operation_requirements" USING btree ("tenant_id", "qc_template_id");
