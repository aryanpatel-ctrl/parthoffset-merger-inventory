-- Quality Hold in the in-process check (owner 2026-12-14, the flowchart: Quantity Based QC → Hold → Quality Hold → back to
-- QC): a check by quantity may put a count of what it inspected on hold, with a reason; held pieces neither go on nor wait
-- for a Rejection Note. A later check of those pieces (hold_of: the check whose hold it decides) accepts or rejects them;
-- cancelled, the hold is open again
ALTER TABLE "process_quality_checks" ADD COLUMN "on_hold" numeric(14, 3);--> statement-breakpoint
ALTER TABLE "process_quality_checks" ADD COLUMN "hold_reason" text;--> statement-breakpoint
ALTER TABLE "process_quality_checks" ADD COLUMN "hold_of" uuid;--> statement-breakpoint
ALTER TABLE "process_quality_checks" ADD CONSTRAINT "process_quality_checks_hold_of_fk" FOREIGN KEY ("tenant_id", "hold_of") REFERENCES "process_quality_checks"("tenant_id", "id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "process_quality_checks_hold_of_fk_idx" ON "process_quality_checks" USING btree ("tenant_id", "hold_of");--> statement-breakpoint
ALTER TABLE "process_quality_checks" ADD CONSTRAINT "process_quality_checks_hold" CHECK (("on_hold" IS NULL OR ("on_hold" > 0 AND "accepted" IS NOT NULL AND "hold_reason" IS NOT NULL AND "hold_of" IS NULL)) AND ("hold_of" IS NULL OR "accepted" IS NOT NULL));
