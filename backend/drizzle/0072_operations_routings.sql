CREATE TABLE "routing_steps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"routing_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"operation" text NOT NULL,
	"required" boolean DEFAULT false NOT NULL,
	"work_centre_id" uuid,
	"may_run_outside" boolean DEFAULT false NOT NULL,
	CONSTRAINT "routing_steps_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "routing_steps_seq_positive" CHECK ("routing_steps"."seq" > 0),
	CONSTRAINT "routing_steps_operation_known" CHECK ("routing_steps"."operation" = any(array['sheeting', 'printing', 'coating', 'lamination', 'foil', 'spot_uv', 'emboss', 'die_cut', 'die_cut_emboss', 'guillotine', 'stripping', 'pasting', 'folding', 'binding', 'packing']::text[]))
);
--> statement-breakpoint
CREATE TABLE "routings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"product_id" uuid,
	"notes" text,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "routings_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "suppliers" DROP CONSTRAINT "suppliers_roles";--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "operation_kinds" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "outside" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "supplier_id" uuid;--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "max_colours" integer;--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "make_ready_waste_sheets" integer;--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "running_waste_pct" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "crew_size" integer;--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "labour_rate_per_hour" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "capacity_hours_per_day" numeric(4, 2);--> statement-breakpoint
ALTER TABLE "routing_steps" ADD CONSTRAINT "routing_steps_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routing_steps" ADD CONSTRAINT "routing_steps_routing_fk" FOREIGN KEY ("tenant_id","routing_id") REFERENCES "public"."routings"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routing_steps" ADD CONSTRAINT "routing_steps_work_centre_fk" FOREIGN KEY ("tenant_id","work_centre_id") REFERENCES "public"."machines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routings" ADD CONSTRAINT "routings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routings" ADD CONSTRAINT "routings_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routings" ADD CONSTRAINT "routings_category_fk" FOREIGN KEY ("tenant_id","category_id") REFERENCES "public"."categories"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routings" ADD CONSTRAINT "routings_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "routing_steps_seq" ON "routing_steps" USING btree ("routing_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "routing_steps_operation" ON "routing_steps" USING btree ("routing_id","operation");--> statement-breakpoint
CREATE UNIQUE INDEX "routings_one_active" ON "routings" USING btree ("tenant_id","plant_id","category_id",coalesce("product_id", '00000000-0000-0000-0000-000000000000'::uuid)) WHERE "routings"."status" = 1;--> statement-breakpoint
ALTER TABLE "machines" ADD CONSTRAINT "machines_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_roles" CHECK (cardinality("suppliers"."roles") > 0 and "suppliers"."roles" <@ array['material', 'tooling', 'job_work']::text[]);--> statement-breakpoint
ALTER TABLE "machines" ADD CONSTRAINT "machines_operations" CHECK ("machines"."operation_kinds" <@ array['sheeting', 'printing', 'coating', 'lamination', 'foil', 'spot_uv', 'emboss', 'die_cut', 'die_cut_emboss', 'guillotine', 'stripping', 'pasting', 'folding', 'binding', 'packing']::text[]);--> statement-breakpoint
ALTER TABLE "machines" ADD CONSTRAINT "machines_outside" CHECK ("machines"."outside" = ("machines"."supplier_id" is not null));--> statement-breakpoint
ALTER TABLE "machines" ADD CONSTRAINT "machines_resources" CHECK (coalesce("machines"."max_colours", 1) between 1 and 12 and coalesce("machines"."make_ready_waste_sheets", 0) >= 0 and coalesce("machines"."running_waste_pct", 0) between 0 and 100
    and coalesce("machines"."crew_size", 0) >= 0 and coalesce("machines"."labour_rate_per_hour", 0) >= 0 and coalesce("machines"."capacity_hours_per_day", 1) > 0 and coalesce("machines"."capacity_hours_per_day", 1) <= 24);--> statement-breakpoint
-- Row-level security for the new tables (same policy as 0001_tenant_isolation)
ALTER TABLE "routings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "routings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "routings"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "routing_steps" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "routing_steps" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "routing_steps"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);
