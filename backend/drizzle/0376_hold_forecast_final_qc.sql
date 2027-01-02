-- Manufacturing gaps, first part (owner 2027-01-01): Final QC's check points on each line, the customer's OK for
-- what is used as is (in process and finished), an end date on the operator's link
ALTER TABLE "work_order_receipt_lines" ADD COLUMN "qc_template_name" text;
--> statement-breakpoint
ALTER TABLE "work_order_receipt_lines" ADD COLUMN "qc_template_version" integer;
--> statement-breakpoint
ALTER TABLE "work_order_receipt_lines" ADD COLUMN "qc_points" jsonb;
--> statement-breakpoint
ALTER TABLE "work_order_receipt_lines" ADD CONSTRAINT "work_order_receipt_lines_points" CHECK (("work_order_receipt_lines"."qc_points" is null) = ("work_order_receipt_lines"."qc_template_name" is null) and ("work_order_receipt_lines"."qc_points" is null or "work_order_receipt_lines"."accepted" is not null));
--> statement-breakpoint
ALTER TABLE "work_order_qc_decisions" ADD COLUMN "customer_by" text;
--> statement-breakpoint
ALTER TABLE "work_order_qc_decisions" ADD COLUMN "customer_on" date;
--> statement-breakpoint
ALTER TABLE "work_order_qc_decisions" ADD CONSTRAINT "work_order_qc_decisions_customer" CHECK (("work_order_qc_decisions"."customer_by" is null) = ("work_order_qc_decisions"."customer_on" is null) and ("work_order_qc_decisions"."customer_by" is null or ("work_order_qc_decisions"."use_as_is_qty" > 0 and length("work_order_qc_decisions"."customer_by") between 2 and 120)));
--> statement-breakpoint
ALTER TABLE "fg_decisions" ADD COLUMN "use_as_is_qty" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "fg_decisions" ADD COLUMN "concession" text;
--> statement-breakpoint
ALTER TABLE "fg_decisions" ADD COLUMN "customer_by" text;
--> statement-breakpoint
ALTER TABLE "fg_decisions" ADD COLUMN "customer_on" date;
--> statement-breakpoint
ALTER TABLE "fg_decisions" DROP CONSTRAINT "fg_decisions_figures";
--> statement-breakpoint
ALTER TABLE "fg_decisions" ADD CONSTRAINT "fg_decisions_figures" CHECK ("fg_decisions"."good_qty" >= 0 and "fg_decisions"."use_as_is_qty" >= 0 and "fg_decisions"."rework_qty" >= 0 and "fg_decisions"."scrap_qty" >= 0 and "fg_decisions"."good_qty" + "fg_decisions"."use_as_is_qty" + "fg_decisions"."rework_qty" + "fg_decisions"."scrap_qty" > 0 and ("fg_decisions"."scrap_qty" = 0 or "fg_decisions"."reason_id" is not null));
--> statement-breakpoint
ALTER TABLE "fg_decisions" ADD CONSTRAINT "fg_decisions_customer" CHECK (("fg_decisions"."use_as_is_qty" > 0) = ("fg_decisions"."concession" is not null) and ("fg_decisions"."customer_by" is null) = ("fg_decisions"."customer_on" is null) and ("fg_decisions"."customer_by" is null or ("fg_decisions"."use_as_is_qty" > 0 and length("fg_decisions"."customer_by") between 2 and 120)));
--> statement-breakpoint
ALTER TABLE "operator_links" ADD COLUMN "expires_at" timestamp with time zone;
