CREATE TABLE "operation_standards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"plant_id" uuid,
	"operation" text NOT NULL,
	"speed_per_hour" integer,
	"make_ready_minutes" numeric(8, 2),
	"make_ready_waste" integer,
	"running_waste_pct" numeric(5, 2),
	"source" text DEFAULT 'factory' NOT NULL,
	"notes" text,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "operation_standards_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "operation_standards_operation" CHECK ("operation_standards"."operation" = any(array['sheeting', 'printing', 'coating', 'lamination', 'foil', 'spot_uv', 'emboss', 'die_cut', 'die_cut_emboss', 'guillotine', 'stripping', 'pasting', 'folding', 'binding', 'packing']::text[])),
	CONSTRAINT "operation_standards_source" CHECK ("operation_standards"."source" in ('estimate', 'factory')),
	CONSTRAINT "operation_standards_figures" CHECK (coalesce("operation_standards"."speed_per_hour", 1) > 0 and coalesce("operation_standards"."make_ready_minutes", 0) >= 0 and coalesce("operation_standards"."make_ready_waste", 0) >= 0
    and coalesce("operation_standards"."running_waste_pct", 0) between 0 and 100)
);
--> statement-breakpoint
DROP INDEX "routings_one_active";--> statement-breakpoint
ALTER TABLE "routings" ALTER COLUMN "category_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "operation_standards" ADD CONSTRAINT "operation_standards_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_standards" ADD CONSTRAINT "operation_standards_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "operation_standards_one_active" ON "operation_standards" USING btree ("tenant_id",coalesce("plant_id", '00000000-0000-0000-0000-000000000000'::uuid),"operation") WHERE "operation_standards"."status" = 1;--> statement-breakpoint
CREATE UNIQUE INDEX "routings_one_active" ON "routings" USING btree ("tenant_id","plant_id",coalesce("category_id", '00000000-0000-0000-0000-000000000000'::uuid),coalesce("product_id", '00000000-0000-0000-0000-000000000000'::uuid)) WHERE "routings"."status" = 1;--> statement-breakpoint
ALTER TABLE "routings" ADD CONSTRAINT "routings_product_category" CHECK ("routings"."product_id" is null or "routings"."category_id" is not null);--> statement-breakpoint
-- Row-level security for the new table (same policy as 0001_tenant_isolation)
ALTER TABLE "operation_standards" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "operation_standards" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "operation_standards"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);
