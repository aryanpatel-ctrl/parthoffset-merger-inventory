-- Final QC with four buckets (owner 2026-12-20, plan.txt step 27, as the in-process check's): each product's lot is split
-- into accepted (usable), rejected (quarantine, blocked, with its reason), rework (quarantine, blocked: Start rework takes
-- it to a rework card) and on hold (stays quality stock, with why, until Decide hold splits it into the other three).
-- held: what was put on hold (kept once decided; hold_decided_at says when, and its split is added to the other three)
ALTER TABLE "fg_quality_check_lines" ADD COLUMN "rework" numeric(14, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "fg_quality_check_lines" ADD COLUMN "held" numeric(14, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "fg_quality_check_lines" ADD COLUMN "hold_reason" text;--> statement-breakpoint
ALTER TABLE "fg_quality_check_lines" ADD COLUMN "hold_decided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "fg_quality_check_lines" DROP CONSTRAINT "fg_quality_check_lines_split";--> statement-breakpoint
ALTER TABLE "fg_quality_check_lines" ADD CONSTRAINT "fg_quality_check_lines_split" CHECK ("accepted" >= 0 and "rejected" >= 0 and "rework" >= 0 and "held" >= 0
  and "accepted" + "rejected" + "rework" + case when "hold_decided_at" is null then "held" else 0 end = "quantity");--> statement-breakpoint
ALTER TABLE "fg_quality_check_lines" ADD CONSTRAINT "fg_quality_check_lines_hold" CHECK (("held" = 0 and "hold_reason" is null and "hold_decided_at" is null)
  or ("held" > 0 and "hold_reason" is not null and length("hold_reason") between 1 and 300));--> statement-breakpoint
ALTER TABLE "fg_quality_checks" ADD COLUMN "hold_doc_id" uuid;--> statement-breakpoint
ALTER TABLE "fg_quality_checks" ADD COLUMN "hold_decided_by" uuid;--> statement-breakpoint
ALTER TABLE "fg_quality_checks" ADD COLUMN "hold_note" text;--> statement-breakpoint
ALTER TABLE "fg_quality_checks" ADD CONSTRAINT "fg_quality_checks_hold_note" CHECK ("hold_note" is null or length("hold_note") <= 500);--> statement-breakpoint
ALTER TABLE "fg_quality_checks" ADD CONSTRAINT "fg_quality_checks_hold_decided_by_fk" FOREIGN KEY ("tenant_id","hold_decided_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "fg_quality_checks_hold_decided_by_fk_idx" ON "fg_quality_checks" USING btree ("tenant_id","hold_decided_by");
