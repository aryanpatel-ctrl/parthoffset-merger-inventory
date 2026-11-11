CREATE TABLE "bom_headers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"product_id" uuid,
	"category_id" uuid,
	"plant_id" uuid,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bom_headers_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "bom_headers_one_scope" CHECK ("bom_headers"."product_id" is null or "bom_headers"."category_id" is null)
);
--> statement-breakpoint
CREATE TABLE "bom_line_alternatives" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"line_id" uuid NOT NULL,
	"rank" integer NOT NULL,
	"item_id" uuid NOT NULL,
	"quantity" numeric(18, 6),
	"uom" text NOT NULL,
	"notes" text,
	CONSTRAINT "bom_line_alternatives_quantity" CHECK ("bom_line_alternatives"."quantity" is null or "bom_line_alternatives"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "bom_material_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"item_id" uuid NOT NULL,
	"operation" text,
	"process_option_id" uuid,
	"basis" text NOT NULL,
	"quantity" numeric(18, 6),
	"uom" text NOT NULL,
	"waste_pct" numeric(6, 3),
	"notes" text,
	CONSTRAINT "bom_material_lines_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "bom_material_lines_basis" CHECK ("bom_material_lines"."basis" in ('per_sheet', 'per_sqm', 'per_piece', 'per_plate', 'per_impression', 'fixed_setup', 'per_kg')),
	CONSTRAINT "bom_material_lines_quantity" CHECK ("bom_material_lines"."quantity" is null or "bom_material_lines"."quantity" > 0),
	CONSTRAINT "bom_material_lines_waste" CHECK (coalesce("bom_material_lines"."waste_pct", 0) between 0 and 100)
);
--> statement-breakpoint
CREATE TABLE "bom_process_lines" (
	"version_id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"process_side" text,
	"front" jsonb,
	"back" jsonb,
	"finishing" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bom_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"header_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"routing_id" uuid,
	"notes" text,
	"source_job_sheet_id" uuid,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bom_versions_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "bom_versions_dates" CHECK ("bom_versions"."effective_to" is null or "bom_versions"."effective_to" >= "bom_versions"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "material_rules" DROP CONSTRAINT "material_rules_basis";--> statement-breakpoint
DROP INDEX "material_rules_one_active";--> statement-breakpoint
ALTER TABLE "material_rules" ADD COLUMN "waste_pct" numeric(6, 3);--> statement-breakpoint
ALTER TABLE "material_rules" ADD COLUMN "approval_status" text DEFAULT 'draft' NOT NULL;--> statement-breakpoint
ALTER TABLE "material_rules" ADD COLUMN "approved_by" uuid;--> statement-breakpoint
ALTER TABLE "material_rules" ADD COLUMN "approved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "material_rules" ADD COLUMN "effective_from" date DEFAULT current_date NOT NULL;--> statement-breakpoint
ALTER TABLE "material_rules" ADD COLUMN "effective_to" date;--> statement-breakpoint
ALTER TABLE "bom_headers" ADD CONSTRAINT "bom_headers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_headers" ADD CONSTRAINT "bom_headers_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_headers" ADD CONSTRAINT "bom_headers_category_fk" FOREIGN KEY ("tenant_id","category_id") REFERENCES "public"."categories"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_headers" ADD CONSTRAINT "bom_headers_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_line_alternatives" ADD CONSTRAINT "bom_line_alternatives_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_line_alternatives" ADD CONSTRAINT "bom_line_alternatives_line_fk" FOREIGN KEY ("tenant_id","line_id") REFERENCES "public"."bom_material_lines"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_line_alternatives" ADD CONSTRAINT "bom_line_alternatives_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_material_lines" ADD CONSTRAINT "bom_material_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_material_lines" ADD CONSTRAINT "bom_material_lines_version_fk" FOREIGN KEY ("tenant_id","version_id") REFERENCES "public"."bom_versions"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_material_lines" ADD CONSTRAINT "bom_material_lines_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_material_lines" ADD CONSTRAINT "bom_material_lines_option_fk" FOREIGN KEY ("tenant_id","process_option_id") REFERENCES "public"."process_options"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_process_lines" ADD CONSTRAINT "bom_process_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_process_lines" ADD CONSTRAINT "bom_process_lines_version_fk" FOREIGN KEY ("tenant_id","version_id") REFERENCES "public"."bom_versions"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_versions" ADD CONSTRAINT "bom_versions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_versions" ADD CONSTRAINT "bom_versions_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_versions" ADD CONSTRAINT "bom_versions_header_fk" FOREIGN KEY ("tenant_id","header_id") REFERENCES "public"."bom_headers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_versions" ADD CONSTRAINT "bom_versions_routing_fk" FOREIGN KEY ("tenant_id","routing_id") REFERENCES "public"."routings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_versions" ADD CONSTRAINT "bom_versions_sheet_fk" FOREIGN KEY ("tenant_id","source_job_sheet_id") REFERENCES "public"."job_sheets"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bom_headers_code" ON "bom_headers" USING btree ("tenant_id","code");--> statement-breakpoint
CREATE INDEX "bom_headers_product" ON "bom_headers" USING btree ("tenant_id","product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bom_line_alternatives_rank" ON "bom_line_alternatives" USING btree ("line_id","rank");--> statement-breakpoint
CREATE UNIQUE INDEX "bom_line_alternatives_item" ON "bom_line_alternatives" USING btree ("line_id","item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bom_material_lines_no" ON "bom_material_lines" USING btree ("version_id","line_no");--> statement-breakpoint
CREATE UNIQUE INDEX "bom_versions_number" ON "bom_versions" USING btree ("tenant_id","header_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "material_rules_one_active" ON "material_rules" USING btree ("tenant_id","operation",coalesce("process_option_id", '00000000-0000-0000-0000-000000000000'::uuid),"item_id","effective_from","approval_status") WHERE "material_rules"."status" = 1;--> statement-breakpoint
ALTER TABLE "material_rules" ADD CONSTRAINT "material_rules_waste" CHECK (coalesce("material_rules"."waste_pct", 0) between 0 and 100);--> statement-breakpoint
ALTER TABLE "material_rules" ADD CONSTRAINT "material_rules_approval" CHECK ("material_rules"."approval_status" in ('draft', 'approved'));--> statement-breakpoint
ALTER TABLE "material_rules" ADD CONSTRAINT "material_rules_dates" CHECK ("material_rules"."effective_to" is null or "material_rules"."effective_to" >= "material_rules"."effective_from");--> statement-breakpoint
ALTER TABLE "material_rules" ADD CONSTRAINT "material_rules_basis" CHECK ("material_rules"."basis" in ('per_sheet', 'per_sqm', 'per_piece', 'per_plate', 'per_impression', 'fixed_setup', 'per_kg'));--> statement-breakpoint
UPDATE "material_rules" SET "approval_status" = 'approved', "effective_from" = "created_at"::date;--> statement-breakpoint
ALTER TABLE "bom_headers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "bom_headers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "bom_headers"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "bom_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "bom_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "bom_versions"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "bom_material_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "bom_material_lines" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "bom_material_lines"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "bom_line_alternatives" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "bom_line_alternatives" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "bom_line_alternatives"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "bom_process_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "bom_process_lines" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "bom_process_lines"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
