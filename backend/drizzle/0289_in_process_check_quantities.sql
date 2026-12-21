-- QC by quantity on in-house steps (owner 2026-12-13): an in-process check says how many of what the step made it
-- accepted and rejected; only the accepted go on. Its rejected wait for a Rejection Note's decision (rework, scrap, waste),
-- as a job worker's do: a note is of a job work inward, or of an in-process check. Rework makes a corrective card
ALTER TABLE "process_quality_checks" ADD COLUMN "accepted" numeric(14, 3);--> statement-breakpoint
ALTER TABLE "process_quality_checks" ADD COLUMN "rejected" numeric(14, 3);--> statement-breakpoint
ALTER TABLE "process_quality_checks" ADD CONSTRAINT "process_quality_checks_quantities" CHECK (("accepted" is null) = ("rejected" is null) and ("accepted" is null or ("accepted" >= 0 and "rejected" >= 0)));--> statement-breakpoint
ALTER TABLE "rejection_notes" ALTER COLUMN "challan_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "rejection_notes" ALTER COLUMN "inward_no" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "rejection_notes" ALTER COLUMN "supplier_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "rejection_notes" ADD COLUMN "check_id" uuid;--> statement-breakpoint
ALTER TABLE "rejection_notes" ADD COLUMN "corrective_id" uuid;--> statement-breakpoint
ALTER TABLE "rejection_notes" ADD CONSTRAINT "rejection_notes_check_fk" FOREIGN KEY ("tenant_id","check_id") REFERENCES "public"."process_quality_checks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rejection_notes" ADD CONSTRAINT "rejection_notes_corrective_fk" FOREIGN KEY ("tenant_id","corrective_id") REFERENCES "public"."operation_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rejection_notes_check_id_fk_idx" ON "rejection_notes" USING btree ("tenant_id","check_id");--> statement-breakpoint
CREATE INDEX "rejection_notes_corrective_id_fk_idx" ON "rejection_notes" USING btree ("tenant_id","corrective_id");--> statement-breakpoint
ALTER TABLE "rejection_notes" ADD CONSTRAINT "rejection_notes_of" CHECK (("check_id" is null and "challan_id" is not null and "inward_no" is not null and "supplier_id" is not null) or ("check_id" is not null and "challan_id" is null and "inward_no" is null));
