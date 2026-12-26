-- The Job Plan takes over what the old Job Card had (owner 2026-12-26): the extra sheets (the Job Sheet's wastage, the
-- planner may change them on a draft) and the trim waste, a short text for the cutter. The gross sheets already count
-- the extra, so a plan made before says what part of them it is. And the words "Job Card" go: its cancel reason is the
-- Work Order's
ALTER TABLE "job_plans" ADD COLUMN "extra_sheets" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "job_plans" ADD COLUMN "trim_waste" text;
--> statement-breakpoint
UPDATE "job_plans" p SET "extra_sheets" = least(s."wastage", p."gross_sheets") FROM "job_sheets" s WHERE s."tenant_id" = p."tenant_id" AND s."id" = p."job_sheet_id" AND s."wastage" > 0;
--> statement-breakpoint
ALTER TABLE "job_plans" ADD CONSTRAINT "job_plans_extra_sheets" CHECK ("job_plans"."extra_sheets" >= 0 and "job_plans"."extra_sheets" <= "job_plans"."gross_sheets");
--> statement-breakpoint
ALTER TABLE "job_plans" ADD CONSTRAINT "job_plans_trim_waste" CHECK ("job_plans"."trim_waste" is null or length("job_plans"."trim_waste") between 1 and 20);
--> statement-breakpoint
UPDATE "reasons" r SET "label" = 'Work Order Cancelled' WHERE r."label" = 'Job Card Cancelled'
  AND NOT EXISTS (SELECT 1 FROM "reasons" o WHERE o."tenant_id" = r."tenant_id" AND o."kind" = r."kind" AND lower(o."label") = 'work order cancelled');
