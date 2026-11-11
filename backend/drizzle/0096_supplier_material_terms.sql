CREATE TABLE "supplier_material_terms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"pack_size" numeric(18, 3),
	"moq" numeric(18, 3),
	"purchase_multiple" numeric(18, 3),
	"purchase_uom" text,
	"lead_time_days" integer,
	"effective_from" date DEFAULT current_date NOT NULL,
	"effective_to" date,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_material_terms_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "supplier_material_terms_figures" CHECK (coalesce("supplier_material_terms"."pack_size", 1) > 0 and coalesce("supplier_material_terms"."moq", 0) >= 0 and coalesce("supplier_material_terms"."purchase_multiple", 1) > 0 and coalesce("supplier_material_terms"."lead_time_days", 0) between 0 and 365 and "supplier_material_terms"."status" in ('active', 'deleted')),
	CONSTRAINT "supplier_material_terms_dates" CHECK ("supplier_material_terms"."effective_to" is null or "supplier_material_terms"."effective_to" >= "supplier_material_terms"."effective_from")
);
--> statement-breakpoint
ALTER TABLE "supplier_material_terms" ADD CONSTRAINT "supplier_material_terms_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_material_terms" ADD CONSTRAINT "supplier_material_terms_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_material_terms" ADD CONSTRAINT "supplier_material_terms_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_material_terms" ADD CONSTRAINT "supplier_material_terms_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_material_terms_one_version" ON "supplier_material_terms" USING btree ("tenant_id","company_id","supplier_id","item_id","effective_from") WHERE "supplier_material_terms"."status" = 'active';--> statement-breakpoint
CREATE INDEX "supplier_material_terms_item" ON "supplier_material_terms" USING btree ("tenant_id","item_id");--> statement-breakpoint
ALTER TABLE "supplier_material_terms" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "supplier_material_terms" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "supplier_material_terms"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
