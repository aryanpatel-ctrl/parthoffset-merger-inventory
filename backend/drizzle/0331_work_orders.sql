-- Manufacturing step 2 of the rebuild (owner 2026-12-24; the 40-page PDF "Job sheet to shop floor" pages 4, 16, 19, 21,
-- 24): the Work Order, made once from an approved Job Plan, with one process order a route step and one MR (mr_type job,
-- job_doc_id = the work order) asking every material line of the plan. Its material need-by date is proposed as the
-- order's due date less the standard production days (setting manufacturing.standard_production_days); another date
-- keeps its reason. A document WO-YYYY-####: created → material pending (its MR sent to procurement), or cancelled.
CREATE TABLE "work_orders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"job_plan_id" uuid NOT NULL,
	"job_sheet_id" uuid NOT NULL,
	"sheet_revision" integer NOT NULL,
	"order_id" uuid NOT NULL,
	"target_qty" integer NOT NULL,
	"due_date" date NOT NULL,
	"priority" text DEFAULT 'normal' NOT NULL,
	"need_by" date NOT NULL,
	"need_by_proposed" date NOT NULL,
	"standard_days" integer NOT NULL,
	"need_by_reason" text,
	"notes" text,
	"cancelled_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_orders_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "work_orders_figures" CHECK ("work_orders"."sheet_revision" > 0 and "work_orders"."target_qty" > 0 and "work_orders"."standard_days" >= 0),
	CONSTRAINT "work_orders_priority" CHECK ("work_orders"."priority" in ('normal', 'high', 'urgent')),
	CONSTRAINT "work_orders_texts" CHECK (("work_orders"."need_by_reason" is null or length("work_orders"."need_by_reason") between 5 and 500) and ("work_orders"."notes" is null or length("work_orders"."notes") <= 2000))
);
--> statement-breakpoint
CREATE TABLE "work_order_operations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"wo_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"operation" text NOT NULL,
	"after" integer[] DEFAULT '{}'::integer[] NOT NULL,
	"in_qty" integer NOT NULL,
	"in_unit" text NOT NULL,
	"out_qty" integer NOT NULL,
	"out_unit" text NOT NULL,
	CONSTRAINT "work_order_operations_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "work_order_operations_figures" CHECK ("work_order_operations"."seq" > 0 and "work_order_operations"."in_qty" >= 0 and "work_order_operations"."out_qty" >= 0 and length("work_order_operations"."in_unit") between 1 and 30 and length("work_order_operations"."out_unit") between 1 and 30)
);
--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_job_plan_fk" FOREIGN KEY ("tenant_id","job_plan_id") REFERENCES "public"."job_plans"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_job_sheet_fk" FOREIGN KEY ("tenant_id","job_sheet_id") REFERENCES "public"."job_sheets"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_order_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."orders_received"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_operations" ADD CONSTRAINT "work_order_operations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_operations" ADD CONSTRAINT "work_order_operations_wo_fk" FOREIGN KEY ("tenant_id","wo_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_operations" ADD CONSTRAINT "work_order_operations_operation_fk" FOREIGN KEY ("tenant_id","operation") REFERENCES "public"."operation_types"("tenant_id","code") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "work_orders_one_live" ON "work_orders" USING btree ("tenant_id","job_plan_id") WHERE "work_orders"."cancelled_at" is null;
--> statement-breakpoint
CREATE INDEX "work_orders_job_plan_fk_idx" ON "work_orders" USING btree ("tenant_id","job_plan_id");
--> statement-breakpoint
CREATE INDEX "work_orders_job_sheet_fk_idx" ON "work_orders" USING btree ("tenant_id","job_sheet_id");
--> statement-breakpoint
CREATE INDEX "work_orders_order_fk_idx" ON "work_orders" USING btree ("tenant_id","order_id");
--> statement-breakpoint
CREATE INDEX "work_orders_plant_fk_idx" ON "work_orders" USING btree ("tenant_id","plant_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "work_order_operations_seq" ON "work_order_operations" USING btree ("wo_id","seq");
--> statement-breakpoint
CREATE INDEX "work_order_operations_wo_fk_idx" ON "work_order_operations" USING btree ("tenant_id","wo_id");
--> statement-breakpoint
CREATE INDEX "work_order_operations_operation_fk_idx" ON "work_order_operations" USING btree ("tenant_id","operation");
--> statement-breakpoint
CREATE TRIGGER "work_orders_updated_at" BEFORE UPDATE ON "work_orders" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "work_orders" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "work_orders" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "work_orders" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "work_order_operations" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "work_order_operations" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "work_order_operations" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- The work order's statuses so far (documents.status follows them: 0201); the later ones come with their steps
INSERT INTO "meta"."doc_type_statuses" (doc_type, status) VALUES ('WO', 'created'), ('WO', 'material_pending'), ('WO', 'cancelled') ON CONFLICT DO NOTHING;
