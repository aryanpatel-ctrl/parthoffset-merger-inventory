CREATE TABLE "job_material_demand_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"demand_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"scope" text NOT NULL,
	"row_id" uuid,
	"order_number" text,
	"item_id" uuid NOT NULL,
	"operation" text,
	"required_qty" numeric(18, 6) NOT NULL,
	"uom" text NOT NULL,
	"required_stock" numeric(18, 6) NOT NULL,
	"method" text NOT NULL,
	"source" text NOT NULL,
	"how" text NOT NULL,
	CONSTRAINT "job_material_demand_lines_scope" CHECK ("job_material_demand_lines"."scope" in ('shared', 'product'))
);
--> statement-breakpoint
CREATE TABLE "job_material_demands" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"gang_job_id" uuid,
	"snapshot_id" uuid NOT NULL,
	"completeness" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_material_demands_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "job_material_demands_completeness" CHECK ("job_material_demands"."completeness" in ('complete', 'incomplete'))
);
--> statement-breakpoint
ALTER TABLE "job_material_demand_lines" ADD CONSTRAINT "job_material_demand_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_material_demand_lines" ADD CONSTRAINT "job_material_demand_lines_demand_fk" FOREIGN KEY ("tenant_id","demand_id") REFERENCES "public"."job_material_demands"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_material_demand_lines" ADD CONSTRAINT "job_material_demand_lines_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_material_demand_lines" ADD CONSTRAINT "job_material_demand_lines_row_fk" FOREIGN KEY ("tenant_id","row_id") REFERENCES "public"."job_card_rows"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_material_demands" ADD CONSTRAINT "job_material_demands_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_material_demands" ADD CONSTRAINT "job_material_demands_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_material_demands" ADD CONSTRAINT "job_material_demands_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_material_demands" ADD CONSTRAINT "job_material_demands_gang_fk" FOREIGN KEY ("tenant_id","gang_job_id") REFERENCES "public"."gang_jobs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_material_demands" ADD CONSTRAINT "job_material_demands_snapshot_fk" FOREIGN KEY ("tenant_id","snapshot_id") REFERENCES "public"."material_calculation_snapshots"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "job_material_demand_lines_no" ON "job_material_demand_lines" USING btree ("tenant_id","demand_id","line_no");--> statement-breakpoint
CREATE INDEX "job_material_demand_lines_item" ON "job_material_demand_lines" USING btree ("tenant_id","item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "job_material_demands_card" ON "job_material_demands" USING btree ("tenant_id","card_id");--> statement-breakpoint
ALTER TABLE "job_material_demands" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_material_demands" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_material_demands" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "job_material_demand_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_material_demand_lines" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_material_demand_lines" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
