-- Manufacturing steps 10 and 11 (autonomous run 2026-12-25; the 40-page PDF pages 13-14, 30, 34, 35): job work orders
-- (JWO-YYYY-####: an operation's input sent to a job worker on a challan, received back as the operation's output
-- entries, each through QC, closed once nothing is outside) and machine breakdowns (MDT-YYYY-####: open → under repair →
-- tested → released → closed; the machine blocked until released; the remaining input may go to job work meanwhile).
-- A run at a job worker has no operator; a receipt from one names its job work order
INSERT INTO "meta"."doc_type_statuses" (doc_type, status) VALUES ('JWO', 'draft'), ('JWO', 'sent'), ('JWO', 'closed'), ('JWO', 'cancelled'),
  ('MDT', 'open'), ('MDT', 'under_repair'), ('MDT', 'tested'), ('MDT', 'released'), ('MDT', 'closed'), ('MDT', 'cancelled') ON CONFLICT DO NOTHING;
--> statement-breakpoint
ALTER TABLE "work_order_runs" ALTER COLUMN "operator_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "work_order_runs" ADD COLUMN "first_sheet_since" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "work_order_runs" DROP CONSTRAINT "work_order_runs_state";
--> statement-breakpoint
ALTER TABLE "work_order_runs" ADD CONSTRAINT "work_order_runs_state" CHECK ("work_order_runs"."seq" > 0 and "work_order_runs"."way" in ('in_house', 'job_work') and "work_order_runs"."status" in ('running', 'paused', 'done')
		and ("work_order_runs"."status" = 'done') = ("work_order_runs"."finished_at" is not null) and ("work_order_runs"."way" = 'job_work' or "work_order_runs"."operator_id" is not null));
--> statement-breakpoint
ALTER TABLE "work_order_outputs" ALTER COLUMN "operator_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "work_order_outputs" ADD COLUMN "job_work_id" uuid;
--> statement-breakpoint
ALTER TABLE "work_order_outputs" ADD CONSTRAINT "work_order_outputs_who" CHECK ("work_order_outputs"."operator_id" is not null or "work_order_outputs"."job_work_id" is not null);
--> statement-breakpoint
ALTER TABLE "work_order_output_materials" DROP CONSTRAINT "work_order_output_materials_figures";
--> statement-breakpoint
ALTER TABLE "work_order_output_materials" ADD CONSTRAINT "work_order_output_materials_figures" CHECK ("work_order_output_materials"."source" in ('wip', 'floor', 'vendor') and "work_order_output_materials"."quantity" > 0);
--> statement-breakpoint
CREATE TABLE "machine_downtimes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"machine_id" uuid NOT NULL,
	"wo_id" uuid,
	"seq" integer,
	"run_id" uuid,
	"reason_id" uuid NOT NULL,
	"fault" text,
	"last_good" integer DEFAULT 0 NOT NULL,
	"awaiting_qc" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"repair_note" text,
	"repair_at" timestamp with time zone,
	"test_note" text,
	"tested_at" timestamp with time zone,
	"released_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"created_by" uuid,
	CONSTRAINT "machine_downtimes_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "machine_downtimes_figures" CHECK ("machine_downtimes"."last_good" >= 0 and "machine_downtimes"."awaiting_qc" >= 0 and ("machine_downtimes"."wo_id" is null) = ("machine_downtimes"."seq" is null)),
	CONSTRAINT "machine_downtimes_texts" CHECK (("machine_downtimes"."fault" is null or length("machine_downtimes"."fault") <= 500) and ("machine_downtimes"."repair_note" is null or length("machine_downtimes"."repair_note") <= 500) and ("machine_downtimes"."test_note" is null or length("machine_downtimes"."test_note") <= 500))
);
--> statement-breakpoint
CREATE TABLE "job_work_orders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"wo_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"source" text NOT NULL,
	"downtime_id" uuid,
	"machine_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"change_reason" text,
	"quantity" numeric(18, 3) NOT NULL,
	"expected_return" date NOT NULL,
	"waste_by" text DEFAULT 'job_worker' NOT NULL,
	"vehicle" text,
	"transporter" text,
	"eway_bill" text,
	"note" text,
	"location_id" uuid,
	"run_id" uuid,
	"sent_at" timestamp with time zone,
	"sent_by" uuid,
	"closed_at" timestamp with time zone,
	"closed_by" uuid,
	"close_note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_work_orders_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "job_work_orders_figures" CHECK ("job_work_orders"."seq" > 0 and "job_work_orders"."quantity" > 0 and "job_work_orders"."source" in ('plan', 'downtime') and ("job_work_orders"."source" = 'downtime') = ("job_work_orders"."downtime_id" is not null)
		and "job_work_orders"."waste_by" in ('job_worker', 'us') and ("job_work_orders"."sent_at" is null) = ("job_work_orders"."location_id" is null)),
	CONSTRAINT "job_work_orders_texts" CHECK (("job_work_orders"."vehicle" is null or length("job_work_orders"."vehicle") <= 60) and ("job_work_orders"."transporter" is null or length("job_work_orders"."transporter") <= 120) and ("job_work_orders"."eway_bill" is null or length("job_work_orders"."eway_bill") <= 30)
		and ("job_work_orders"."note" is null or length("job_work_orders"."note") <= 500) and ("job_work_orders"."close_note" is null or length("job_work_orders"."close_note") <= 500) and ("job_work_orders"."change_reason" is null or length("job_work_orders"."change_reason") <= 500))
);
--> statement-breakpoint
CREATE TABLE "job_work_order_materials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"jwo_id" uuid NOT NULL,
	"mr_line_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"uom" text NOT NULL,
	"send_doc_id" uuid NOT NULL,
	"back_qty" numeric(18, 3) DEFAULT '0' NOT NULL,
	"back_doc_id" uuid,
	CONSTRAINT "job_work_order_materials_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "job_work_order_materials_figures" CHECK ("job_work_order_materials"."quantity" > 0 and "job_work_order_materials"."back_qty" >= 0 and "job_work_order_materials"."back_qty" <= "job_work_order_materials"."quantity")
);
--> statement-breakpoint
ALTER TABLE "machine_downtimes" ADD CONSTRAINT "machine_downtimes_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "machine_downtimes" ADD CONSTRAINT "machine_downtimes_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "machine_downtimes" ADD CONSTRAINT "machine_downtimes_machine_fk" FOREIGN KEY ("tenant_id","machine_id") REFERENCES "public"."machines"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "machine_downtimes" ADD CONSTRAINT "machine_downtimes_wo_fk" FOREIGN KEY ("tenant_id","wo_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "machine_downtimes" ADD CONSTRAINT "machine_downtimes_run_fk" FOREIGN KEY ("tenant_id","run_id") REFERENCES "public"."work_order_runs"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "machine_downtimes" ADD CONSTRAINT "machine_downtimes_reason_fk" FOREIGN KEY ("tenant_id","reason_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "machine_downtimes" ADD CONSTRAINT "machine_downtimes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_orders" ADD CONSTRAINT "job_work_orders_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_orders" ADD CONSTRAINT "job_work_orders_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_orders" ADD CONSTRAINT "job_work_orders_wo_fk" FOREIGN KEY ("tenant_id","wo_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_orders" ADD CONSTRAINT "job_work_orders_downtime_fk" FOREIGN KEY ("tenant_id","downtime_id") REFERENCES "public"."machine_downtimes"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_orders" ADD CONSTRAINT "job_work_orders_machine_fk" FOREIGN KEY ("tenant_id","machine_id") REFERENCES "public"."machines"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_orders" ADD CONSTRAINT "job_work_orders_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_orders" ADD CONSTRAINT "job_work_orders_location_fk" FOREIGN KEY ("tenant_id","location_id") REFERENCES "public"."storage_locations"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_orders" ADD CONSTRAINT "job_work_orders_run_fk" FOREIGN KEY ("tenant_id","run_id") REFERENCES "public"."work_order_runs"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_orders" ADD CONSTRAINT "job_work_orders_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_order_materials" ADD CONSTRAINT "job_work_order_materials_jwo_fk" FOREIGN KEY ("tenant_id","jwo_id") REFERENCES "public"."job_work_orders"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_order_materials" ADD CONSTRAINT "job_work_order_materials_mr_line_fk" FOREIGN KEY ("tenant_id","mr_line_id") REFERENCES "public"."mr_lines"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_order_materials" ADD CONSTRAINT "job_work_order_materials_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_order_materials" ADD CONSTRAINT "job_work_order_materials_send_doc_fk" FOREIGN KEY ("tenant_id","send_doc_id") REFERENCES "public"."material_documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_order_materials" ADD CONSTRAINT "job_work_order_materials_back_doc_fk" FOREIGN KEY ("tenant_id","back_doc_id") REFERENCES "public"."material_documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_order_materials" ADD CONSTRAINT "job_work_order_materials_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_outputs" ADD CONSTRAINT "work_order_outputs_job_work_fk" FOREIGN KEY ("tenant_id","job_work_id") REFERENCES "public"."job_work_orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "machine_downtimes_plant_fk_idx" ON "machine_downtimes" USING btree ("tenant_id","plant_id");
--> statement-breakpoint
CREATE INDEX "machine_downtimes_machine_fk_idx" ON "machine_downtimes" USING btree ("tenant_id","machine_id");
--> statement-breakpoint
CREATE INDEX "machine_downtimes_wo_fk_idx" ON "machine_downtimes" USING btree ("tenant_id","wo_id");
--> statement-breakpoint
CREATE INDEX "machine_downtimes_run_fk_idx" ON "machine_downtimes" USING btree ("tenant_id","run_id");
--> statement-breakpoint
CREATE INDEX "machine_downtimes_reason_fk_idx" ON "machine_downtimes" USING btree ("tenant_id","reason_id");
--> statement-breakpoint
CREATE INDEX "machine_downtimes_machine_open" ON "machine_downtimes" USING btree ("machine_id") WHERE "machine_downtimes"."released_at" is null;
--> statement-breakpoint
CREATE INDEX "job_work_orders_plant_fk_idx" ON "job_work_orders" USING btree ("tenant_id","plant_id");
--> statement-breakpoint
CREATE INDEX "job_work_orders_wo_fk_idx" ON "job_work_orders" USING btree ("tenant_id","wo_id");
--> statement-breakpoint
CREATE INDEX "job_work_orders_downtime_fk_idx" ON "job_work_orders" USING btree ("tenant_id","downtime_id");
--> statement-breakpoint
CREATE INDEX "job_work_orders_machine_fk_idx" ON "job_work_orders" USING btree ("tenant_id","machine_id");
--> statement-breakpoint
CREATE INDEX "job_work_orders_supplier_fk_idx" ON "job_work_orders" USING btree ("tenant_id","supplier_id");
--> statement-breakpoint
CREATE INDEX "job_work_orders_location_fk_idx" ON "job_work_orders" USING btree ("tenant_id","location_id");
--> statement-breakpoint
CREATE INDEX "job_work_orders_run_fk_idx" ON "job_work_orders" USING btree ("tenant_id","run_id");
--> statement-breakpoint
CREATE INDEX "job_work_order_materials_jwo_fk_idx" ON "job_work_order_materials" USING btree ("tenant_id","jwo_id");
--> statement-breakpoint
CREATE INDEX "job_work_order_materials_mr_line_fk_idx" ON "job_work_order_materials" USING btree ("tenant_id","mr_line_id");
--> statement-breakpoint
CREATE INDEX "job_work_order_materials_item_fk_idx" ON "job_work_order_materials" USING btree ("tenant_id","item_id");
--> statement-breakpoint
CREATE INDEX "job_work_order_materials_send_doc_fk_idx" ON "job_work_order_materials" USING btree ("tenant_id","send_doc_id");
--> statement-breakpoint
CREATE INDEX "job_work_order_materials_back_doc_fk_idx" ON "job_work_order_materials" USING btree ("tenant_id","back_doc_id");
--> statement-breakpoint
CREATE INDEX "work_order_outputs_job_work_fk_idx" ON "work_order_outputs" USING btree ("tenant_id","job_work_id");
--> statement-breakpoint
ALTER TABLE "machine_downtimes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "machine_downtimes" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "machine_downtimes" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "job_work_orders" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "job_work_orders" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_work_orders" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "job_work_order_materials" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "job_work_order_materials" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_work_order_materials" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
UPDATE "roles" SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest("permissions" || ARRAY['workOrder_jobwork']::text[]) AS p
), "updated_at" = now()
WHERE 'jobcardgenerate_update' = any("permissions") AND NOT ('workOrder_jobwork' = any("permissions"));
--> statement-breakpoint
UPDATE "roles" SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest("permissions" || ARRAY['workOrder_downtime']::text[]) AS p
), "updated_at" = now()
WHERE 'jobcardgenerate_update' = any("permissions") AND NOT ('workOrder_downtime' = any("permissions"));
