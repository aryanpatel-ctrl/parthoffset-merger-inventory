-- The shop floor's scrap (owner 2026-12-31): it stays with the process that made it and never goes into the next Production;
-- only the Make Ready of Die-cut and Pasting uses it, naming whose it is. In-process QC checks the Sorting beside the good
ALTER TABLE "work_order_runs" ADD COLUMN "scrap_apart" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
-- A run counted before this took the scrap with its input: it keeps the flow it ran in
UPDATE "work_order_runs" SET "scrap_apart" = false WHERE "phase" IS NULL OR "phase" = 'counted';
--> statement-breakpoint
ALTER TABLE "work_order_make_ready_uses" ADD COLUMN "from_seq" integer;
--> statement-breakpoint
ALTER TABLE "work_order_make_ready_uses" ADD CONSTRAINT "work_order_make_ready_uses_from" CHECK ("work_order_make_ready_uses"."from_seq" is null or ("work_order_make_ready_uses"."from_seq" > 0 and "work_order_make_ready_uses"."category" = 'scrap' and not "work_order_make_ready_uses"."again"));
--> statement-breakpoint
-- Its Sorting waits for QC with its good (set at the count, when its lots are checked)
ALTER TABLE "work_order_outputs" ADD COLUMN "sorting_qc" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "work_order_inspections" ADD COLUMN "sorting_qty" integer DEFAULT 0 NOT NULL, ADD COLUMN "sorting_rejected_qty" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "work_order_inspections" DROP CONSTRAINT "work_order_inspections_figures";
--> statement-breakpoint
ALTER TABLE "work_order_inspections" ADD CONSTRAINT "work_order_inspections_figures" CHECK ("work_order_inspections"."quantity" >= 0 and "work_order_inspections"."accepted_qty" >= 0 and "work_order_inspections"."held_qty" >= 0 and "work_order_inspections"."rework_qty" >= 0 and "work_order_inspections"."rejected_qty" >= 0
		and "work_order_inspections"."accepted_qty" + "work_order_inspections"."held_qty" + "work_order_inspections"."rework_qty" + "work_order_inspections"."rejected_qty" = "work_order_inspections"."quantity"
		and "work_order_inspections"."sorting_rejected_qty" >= 0 and "work_order_inspections"."sorting_qty" >= "work_order_inspections"."sorting_rejected_qty" and ("work_order_inspections"."kind" = 'lot' or "work_order_inspections"."sorting_qty" = 0)
		and ("work_order_inspections"."kind" <> 'first_sheet' or "work_order_inspections"."quantity" = 0) and ("work_order_inspections"."kind" = 'first_sheet' or "work_order_inspections"."quantity" + "work_order_inspections"."sorting_qty" > 0)
		and ("work_order_inspections"."result" = 'approved' or "work_order_inspections"."accepted_qty" = 0) and ("work_order_inspections"."held_qty" = 0 or "work_order_inspections"."hold_reason" is not null));
