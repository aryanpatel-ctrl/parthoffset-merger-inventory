-- Manufacturing step 8 (owner 2026-12-24): the Shop Floor (the 40-page PDF, pages 10-11, Operation start and the shop
-- floor cycle). An operation of a released work order is started in house (its machine, operator and shift; a way other
-- than planned says why), paused with a downtime reason and resumed, its output recorded entry by entry (good and
-- waste, the material it used: board from the job's work in process, inks and glue from the floor) and finished once
-- its input is accounted for. A work order is Running from its first start
INSERT INTO "meta"."doc_type_statuses" (doc_type, status) VALUES ('WO', 'running') ON CONFLICT DO NOTHING;
--> statement-breakpoint
CREATE TABLE "work_order_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"wo_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"way" text DEFAULT 'in_house' NOT NULL,
	"way_reason" text,
	"machine_id" uuid,
	"operator_id" uuid NOT NULL,
	"shift_id" uuid,
	"status" text DEFAULT 'running' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_by" uuid,
	"finished_at" timestamp with time zone,
	"finished_by" uuid,
	"short_reason_id" uuid,
	"short_note" text,
	CONSTRAINT "work_order_runs_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "work_order_runs_state" CHECK ("work_order_runs"."seq" > 0 and "work_order_runs"."way" in ('in_house') and "work_order_runs"."status" in ('running', 'paused', 'done')
		and ("work_order_runs"."status" = 'done') = ("work_order_runs"."finished_at" is not null)),
	CONSTRAINT "work_order_runs_texts" CHECK (("work_order_runs"."way_reason" is null or length("work_order_runs"."way_reason") <= 500) and ("work_order_runs"."short_note" is null or length("work_order_runs"."short_note") <= 500))
);
--> statement-breakpoint
CREATE TABLE "work_order_run_pauses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"reason_id" uuid NOT NULL,
	"note" text,
	"paused_at" timestamp with time zone DEFAULT now() NOT NULL,
	"paused_by" uuid,
	"resumed_at" timestamp with time zone,
	"resumed_by" uuid,
	CONSTRAINT "work_order_run_pauses_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "work_order_run_pauses_times" CHECK (("work_order_run_pauses"."resumed_at" is null or "work_order_run_pauses"."resumed_at" >= "work_order_run_pauses"."paused_at")
		and ("work_order_run_pauses"."note" is null or length("work_order_run_pauses"."note") <= 500))
);
--> statement-breakpoint
CREATE TABLE "work_order_outputs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"wo_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"entry_no" integer NOT NULL,
	"good_qty" integer NOT NULL,
	"waste_qty" integer NOT NULL,
	"waste_reason_id" uuid,
	"input_qty" numeric(18, 3) NOT NULL,
	"operator_id" uuid NOT NULL,
	"shift_id" uuid,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" uuid,
	"cancel_reason" text,
	CONSTRAINT "work_order_outputs_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "work_order_outputs_figures" CHECK ("work_order_outputs"."seq" > 0 and "work_order_outputs"."entry_no" > 0 and "work_order_outputs"."good_qty" >= 0 and "work_order_outputs"."waste_qty" >= 0
		and "work_order_outputs"."good_qty" + "work_order_outputs"."waste_qty" > 0 and "work_order_outputs"."input_qty" > 0 and ("work_order_outputs"."waste_qty" = 0 or "work_order_outputs"."waste_reason_id" is not null)),
	CONSTRAINT "work_order_outputs_texts" CHECK (("work_order_outputs"."note" is null or length("work_order_outputs"."note") <= 500) and ("work_order_outputs"."cancel_reason" is null or length("work_order_outputs"."cancel_reason") <= 500)
		and ("work_order_outputs"."cancelled_at" is null) = ("work_order_outputs"."cancel_reason" is null))
);
--> statement-breakpoint
CREATE TABLE "work_order_output_materials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"output_id" uuid NOT NULL,
	"mr_line_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"source" text NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"uom" text NOT NULL,
	"material_doc_id" uuid NOT NULL,
	CONSTRAINT "work_order_output_materials_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "work_order_output_materials_figures" CHECK ("work_order_output_materials"."source" in ('wip', 'floor') and "work_order_output_materials"."quantity" > 0)
);
--> statement-breakpoint
ALTER TABLE "work_order_runs" ADD CONSTRAINT "work_order_runs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_runs" ADD CONSTRAINT "work_order_runs_wo_fk" FOREIGN KEY ("tenant_id","wo_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_runs" ADD CONSTRAINT "work_order_runs_machine_fk" FOREIGN KEY ("tenant_id","machine_id") REFERENCES "public"."machines"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_runs" ADD CONSTRAINT "work_order_runs_operator_fk" FOREIGN KEY ("tenant_id","operator_id") REFERENCES "public"."floor_people"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_runs" ADD CONSTRAINT "work_order_runs_shift_fk" FOREIGN KEY ("tenant_id","shift_id") REFERENCES "public"."shifts"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_runs" ADD CONSTRAINT "work_order_runs_short_reason_fk" FOREIGN KEY ("tenant_id","short_reason_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_run_pauses" ADD CONSTRAINT "work_order_run_pauses_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_run_pauses" ADD CONSTRAINT "work_order_run_pauses_run_fk" FOREIGN KEY ("tenant_id","run_id") REFERENCES "public"."work_order_runs"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_run_pauses" ADD CONSTRAINT "work_order_run_pauses_reason_fk" FOREIGN KEY ("tenant_id","reason_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_outputs" ADD CONSTRAINT "work_order_outputs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_outputs" ADD CONSTRAINT "work_order_outputs_run_fk" FOREIGN KEY ("tenant_id","run_id") REFERENCES "public"."work_order_runs"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_outputs" ADD CONSTRAINT "work_order_outputs_wo_fk" FOREIGN KEY ("tenant_id","wo_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_outputs" ADD CONSTRAINT "work_order_outputs_waste_reason_fk" FOREIGN KEY ("tenant_id","waste_reason_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_outputs" ADD CONSTRAINT "work_order_outputs_operator_fk" FOREIGN KEY ("tenant_id","operator_id") REFERENCES "public"."floor_people"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_outputs" ADD CONSTRAINT "work_order_outputs_shift_fk" FOREIGN KEY ("tenant_id","shift_id") REFERENCES "public"."shifts"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_output_materials" ADD CONSTRAINT "work_order_output_materials_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_output_materials" ADD CONSTRAINT "work_order_output_materials_output_fk" FOREIGN KEY ("tenant_id","output_id") REFERENCES "public"."work_order_outputs"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_output_materials" ADD CONSTRAINT "work_order_output_materials_mr_line_fk" FOREIGN KEY ("tenant_id","mr_line_id") REFERENCES "public"."mr_lines"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_output_materials" ADD CONSTRAINT "work_order_output_materials_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_output_materials" ADD CONSTRAINT "work_order_output_materials_doc_fk" FOREIGN KEY ("tenant_id","material_doc_id") REFERENCES "public"."material_documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "work_order_runs_one" ON "work_order_runs" USING btree ("wo_id","seq");
--> statement-breakpoint
CREATE INDEX "work_order_runs_wo_fk_idx" ON "work_order_runs" USING btree ("tenant_id","wo_id");
--> statement-breakpoint
CREATE INDEX "work_order_runs_machine_fk_idx" ON "work_order_runs" USING btree ("tenant_id","machine_id");
--> statement-breakpoint
CREATE INDEX "work_order_runs_operator_fk_idx" ON "work_order_runs" USING btree ("tenant_id","operator_id");
--> statement-breakpoint
CREATE INDEX "work_order_runs_shift_fk_idx" ON "work_order_runs" USING btree ("tenant_id","shift_id");
--> statement-breakpoint
CREATE INDEX "work_order_runs_short_reason_fk_idx" ON "work_order_runs" USING btree ("tenant_id","short_reason_id");
--> statement-breakpoint
CREATE INDEX "work_order_runs_live_machine" ON "work_order_runs" USING btree ("machine_id") WHERE "work_order_runs"."status" <> 'done';
--> statement-breakpoint
CREATE UNIQUE INDEX "work_order_run_pauses_one_open" ON "work_order_run_pauses" USING btree ("run_id") WHERE "work_order_run_pauses"."resumed_at" is null;
--> statement-breakpoint
CREATE INDEX "work_order_run_pauses_run_fk_idx" ON "work_order_run_pauses" USING btree ("tenant_id","run_id");
--> statement-breakpoint
CREATE INDEX "work_order_run_pauses_reason_fk_idx" ON "work_order_run_pauses" USING btree ("tenant_id","reason_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "work_order_outputs_entry" ON "work_order_outputs" USING btree ("run_id","entry_no");
--> statement-breakpoint
CREATE INDEX "work_order_outputs_run_fk_idx" ON "work_order_outputs" USING btree ("tenant_id","run_id");
--> statement-breakpoint
CREATE INDEX "work_order_outputs_wo_fk_idx" ON "work_order_outputs" USING btree ("tenant_id","wo_id");
--> statement-breakpoint
CREATE INDEX "work_order_outputs_waste_reason_fk_idx" ON "work_order_outputs" USING btree ("tenant_id","waste_reason_id");
--> statement-breakpoint
CREATE INDEX "work_order_outputs_operator_fk_idx" ON "work_order_outputs" USING btree ("tenant_id","operator_id");
--> statement-breakpoint
CREATE INDEX "work_order_outputs_shift_fk_idx" ON "work_order_outputs" USING btree ("tenant_id","shift_id");
--> statement-breakpoint
CREATE INDEX "work_order_output_materials_output_fk_idx" ON "work_order_output_materials" USING btree ("tenant_id","output_id");
--> statement-breakpoint
CREATE INDEX "work_order_output_materials_mr_line_fk_idx" ON "work_order_output_materials" USING btree ("tenant_id","mr_line_id");
--> statement-breakpoint
CREATE INDEX "work_order_output_materials_item_fk_idx" ON "work_order_output_materials" USING btree ("tenant_id","item_id");
--> statement-breakpoint
CREATE INDEX "work_order_output_materials_doc_fk_idx" ON "work_order_output_materials" USING btree ("tenant_id","material_doc_id");
--> statement-breakpoint
ALTER TABLE "work_order_runs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "work_order_runs" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "work_order_runs" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "work_order_run_pauses" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "work_order_run_pauses" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "work_order_run_pauses" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "work_order_outputs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "work_order_outputs" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "work_order_outputs" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "work_order_output_materials" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "work_order_output_materials" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "work_order_output_materials" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- Running the shop floor is its own right (start, pause, record output, finish): every role that changes production work
-- gets it now; taken off on the Roles screen
UPDATE "roles" SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest("permissions" || ARRAY['workOrder_floor']::text[]) AS p
), "updated_at" = now()
WHERE 'jobcardgenerate_update' = any("permissions") AND NOT ('workOrder_floor' = any("permissions"));
