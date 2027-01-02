-- Dynamic QC (the architecture flow: QC parameters with min, max, target, reading and instrument, a sample count, a
-- product / customer mapping, evidence on the reading). A check point gets its target, the instrument it is read with
-- and how many samples are read; a QC template may be for named products or customers (asked before the category's);
-- an in-process QC record keeps its photos
ALTER TABLE "qc_check_list_parameters" ADD COLUMN "target_value" numeric(14, 4);
--> statement-breakpoint
ALTER TABLE "qc_check_list_parameters" ADD COLUMN "instrument" text;
--> statement-breakpoint
ALTER TABLE "qc_check_list_parameters" ADD COLUMN "samples" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "qc_check_list_parameters" ADD CONSTRAINT "qc_check_list_parameters_samples" CHECK ("qc_check_list_parameters"."samples" between 1 and 10 and ("qc_check_list_parameters"."instrument" is null or length("qc_check_list_parameters"."instrument") <= 80));
--> statement-breakpoint
ALTER TABLE "qc_check_lists" ADD COLUMN "product_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "qc_check_lists" ADD COLUMN "client_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "work_order_inspections" ADD COLUMN "photo_file_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;
--> statement-breakpoint
ALTER TABLE "work_order_inspections" ADD CONSTRAINT "work_order_inspections_photos" CHECK (cardinality("work_order_inspections"."photo_file_ids") <= 4);
