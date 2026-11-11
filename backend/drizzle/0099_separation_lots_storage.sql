CREATE TABLE "material_storage_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"item_id" uuid,
	"item_type" text,
	"receiving_location_id" uuid,
	"issue_location_id" uuid,
	"allowed_location_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"storage_conditions" text,
	"floor_min" numeric(18, 3),
	"floor_max" numeric(18, 3),
	"replenish_from_location_id" uuid,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "material_storage_policies_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "material_storage_policies_one_subject" CHECK (("material_storage_policies"."item_id" is null) <> ("material_storage_policies"."item_type" is null)),
	CONSTRAINT "material_storage_policies_floor" CHECK (coalesce("material_storage_policies"."floor_min", 0) >= 0 and coalesce("material_storage_policies"."floor_max", 0) >= coalesce("material_storage_policies"."floor_min", 0) and ("material_storage_policies"."item_id" is not null or ("material_storage_policies"."floor_min" is null and "material_storage_policies"."floor_max" is null))),
	CONSTRAINT "material_storage_policies_status" CHECK ("material_storage_policies"."status" in ('active', 'deleted'))
);
--> statement-breakpoint
ALTER TABLE "storage_locations" DROP CONSTRAINT "storage_locations_kind";--> statement-breakpoint
ALTER TABLE "machines" DROP CONSTRAINT "machines_operations";--> statement-breakpoint
ALTER TABLE "material_rules" DROP CONSTRAINT "material_rules_operation";--> statement-breakpoint
ALTER TABLE "operation_standards" DROP CONSTRAINT "operation_standards_operation";--> statement-breakpoint
ALTER TABLE "routing_steps" DROP CONSTRAINT "routing_steps_operation_known";--> statement-breakpoint
ALTER TABLE "material_planning_policies" ADD COLUMN "max_stock" numeric(18, 3);--> statement-breakpoint
ALTER TABLE "material_planning_policies" ADD COLUMN "lot_sizing" text;--> statement-breakpoint
ALTER TABLE "material_planning_policies" ADD COLUMN "review_method" text;--> statement-breakpoint
ALTER TABLE "material_planning_policies" ADD COLUMN "review_days" integer;--> statement-breakpoint
ALTER TABLE "material_storage_policies" ADD CONSTRAINT "material_storage_policies_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_storage_policies" ADD CONSTRAINT "material_storage_policies_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_storage_policies" ADD CONSTRAINT "material_storage_policies_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_storage_policies" ADD CONSTRAINT "material_storage_policies_receiving_fk" FOREIGN KEY ("tenant_id","receiving_location_id") REFERENCES "public"."storage_locations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_storage_policies" ADD CONSTRAINT "material_storage_policies_issue_fk" FOREIGN KEY ("tenant_id","issue_location_id") REFERENCES "public"."storage_locations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_storage_policies" ADD CONSTRAINT "material_storage_policies_replenish_fk" FOREIGN KEY ("tenant_id","replenish_from_location_id") REFERENCES "public"."storage_locations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "material_storage_policies_one_live" ON "material_storage_policies" USING btree ("tenant_id","plant_id",coalesce("item_id"::text, "item_type")) WHERE "material_storage_policies"."status" = 'active';--> statement-breakpoint
CREATE INDEX "material_storage_policies_item" ON "material_storage_policies" USING btree ("tenant_id","item_id");--> statement-breakpoint
ALTER TABLE "storage_locations" ADD CONSTRAINT "storage_locations_kind" CHECK ("storage_locations"."kind" in ('store', 'quarantine', 'production', 'scrap', 'transit', 'wip', 'fg', 'vendor', 'dispatch', 'tooling'));--> statement-breakpoint
ALTER TABLE "material_planning_policies" ADD CONSTRAINT "material_planning_policies_lot_sizing" CHECK ("material_planning_policies"."lot_sizing" is null or "material_planning_policies"."lot_sizing" in ('fixed_quantity', 'lot_for_lot', 'min_max'));--> statement-breakpoint
ALTER TABLE "material_planning_policies" ADD CONSTRAINT "material_planning_policies_review" CHECK (("material_planning_policies"."review_method" is null or "material_planning_policies"."review_method" in ('continuous', 'periodic')) and coalesce("material_planning_policies"."review_days", 1) between 1 and 365);--> statement-breakpoint
ALTER TABLE "material_planning_policies" ADD CONSTRAINT "material_planning_policies_max" CHECK ("material_planning_policies"."item_id" is not null or "material_planning_policies"."max_stock" is null);--> statement-breakpoint
ALTER TABLE "material_planning_policies" ADD CONSTRAINT "material_planning_policies_max_above_min" CHECK ("material_planning_policies"."max_stock" is null or "material_planning_policies"."max_stock" > coalesce("material_planning_policies"."reorder_point", 0));--> statement-breakpoint
ALTER TABLE "machines" ADD CONSTRAINT "machines_operations" CHECK ("machines"."operation_kinds" <@ array['sheeting', 'printing', 'coating', 'gang_separation', 'lamination', 'foil', 'spot_uv', 'emboss', 'die_cut', 'die_cut_emboss', 'guillotine', 'stripping', 'pasting', 'folding', 'binding', 'packing']::text[]);--> statement-breakpoint
ALTER TABLE "material_rules" ADD CONSTRAINT "material_rules_operation" CHECK ("material_rules"."operation" = any(array['sheeting', 'printing', 'coating', 'gang_separation', 'lamination', 'foil', 'spot_uv', 'emboss', 'die_cut', 'die_cut_emboss', 'guillotine', 'stripping', 'pasting', 'folding', 'binding', 'packing']::text[]));--> statement-breakpoint
ALTER TABLE "operation_standards" ADD CONSTRAINT "operation_standards_operation" CHECK ("operation_standards"."operation" = any(array['sheeting', 'printing', 'coating', 'gang_separation', 'lamination', 'foil', 'spot_uv', 'emboss', 'die_cut', 'die_cut_emboss', 'guillotine', 'stripping', 'pasting', 'folding', 'binding', 'packing']::text[]));--> statement-breakpoint
ALTER TABLE "routing_steps" ADD CONSTRAINT "routing_steps_operation_known" CHECK ("routing_steps"."operation" = any(array['sheeting', 'printing', 'coating', 'gang_separation', 'lamination', 'foil', 'spot_uv', 'emboss', 'die_cut', 'die_cut_emboss', 'guillotine', 'stripping', 'pasting', 'folding', 'binding', 'packing']::text[]));--> statement-breakpoint
ALTER TABLE "material_storage_policies" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "material_storage_policies" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "material_storage_policies"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
