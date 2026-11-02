CREATE TABLE "material_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"operation" text NOT NULL,
	"process_option_id" uuid,
	"item_id" uuid NOT NULL,
	"basis" text NOT NULL,
	"quantity" numeric(18, 6) NOT NULL,
	"uom" text NOT NULL,
	"notes" text,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "material_rules_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "material_rules_operation" CHECK ("material_rules"."operation" = any(array['sheeting', 'printing', 'coating', 'lamination', 'foil', 'spot_uv', 'emboss', 'die_cut', 'die_cut_emboss', 'guillotine', 'stripping', 'pasting', 'folding', 'binding', 'packing']::text[])),
	CONSTRAINT "material_rules_basis" CHECK ("material_rules"."basis" in ('per_sheet', 'per_sqm', 'per_piece', 'per_plate')),
	CONSTRAINT "material_rules_quantity" CHECK ("material_rules"."quantity" > 0)
);
--> statement-breakpoint
ALTER TABLE "material_rules" ADD CONSTRAINT "material_rules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_rules" ADD CONSTRAINT "material_rules_option_fk" FOREIGN KEY ("tenant_id","process_option_id") REFERENCES "public"."process_options"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_rules" ADD CONSTRAINT "material_rules_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "material_rules_one_active" ON "material_rules" USING btree ("tenant_id","operation",coalesce("process_option_id", '00000000-0000-0000-0000-000000000000'::uuid),"item_id") WHERE "material_rules"."status" = 1;--> statement-breakpoint
-- Row-level security for the new table (same policy as 0001_tenant_isolation)
ALTER TABLE "material_rules" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "material_rules" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "material_rules"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);
