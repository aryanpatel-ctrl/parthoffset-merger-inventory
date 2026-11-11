ALTER TABLE "item_reorder_rules" RENAME TO "material_planning_policies";--> statement-breakpoint
ALTER TABLE "material_planning_policies" RENAME COLUMN "reorder_level" TO "reorder_point";--> statement-breakpoint
ALTER TABLE "material_planning_policies" DROP CONSTRAINT "item_reorder_rules_figures";--> statement-breakpoint
DROP INDEX "item_reorder_rules_one_per_item";--> statement-breakpoint
ALTER TABLE "material_planning_policies" RENAME CONSTRAINT "item_reorder_rules_tenant_id" TO "material_planning_policies_tenant_id";--> statement-breakpoint
ALTER TABLE "material_planning_policies" RENAME CONSTRAINT "item_reorder_rules_company_fk" TO "material_planning_policies_company_fk";--> statement-breakpoint
ALTER TABLE "material_planning_policies" RENAME CONSTRAINT "item_reorder_rules_pkey" TO "material_planning_policies_pkey";--> statement-breakpoint
ALTER TABLE "material_planning_policies" RENAME CONSTRAINT "item_reorder_rules_item_fk" TO "material_planning_policies_item_fk";--> statement-breakpoint
ALTER TABLE "material_planning_policies" RENAME CONSTRAINT "item_reorder_rules_tenant_id_tenants_id_fk" TO "material_planning_policies_tenant_id_tenants_id_fk";--> statement-breakpoint
ALTER TABLE "material_planning_policies" ALTER COLUMN "item_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "material_planning_policies" ALTER COLUMN "reorder_point" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "material_planning_policies" ALTER COLUMN "reorder_qty" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "material_planning_policies" ALTER COLUMN "lead_time_days" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "material_planning_policies" ALTER COLUMN "lead_time_days" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "material_planning_policies" ADD COLUMN "plant_id" uuid;--> statement-breakpoint
ALTER TABLE "material_planning_policies" ADD COLUMN "item_type" text;--> statement-breakpoint
ALTER TABLE "material_planning_policies" ADD COLUMN "buying_type" text;--> statement-breakpoint
ALTER TABLE "material_planning_policies" ADD COLUMN "safety_stock" numeric(18, 3);--> statement-breakpoint
ALTER TABLE "material_planning_policies" ADD COLUMN "moq" numeric(18, 3);--> statement-breakpoint
ALTER TABLE "material_planning_policies" ADD COLUMN "pack_multiple" numeric(18, 3);--> statement-breakpoint
ALTER TABLE "material_planning_policies" ADD COLUMN "preferred_supplier_id" uuid;--> statement-breakpoint
ALTER TABLE "material_planning_policies" ADD COLUMN "auto_requisition" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "material_planning_policies" ADD COLUMN "effective_from" date DEFAULT current_date NOT NULL;--> statement-breakpoint
ALTER TABLE "material_planning_policies" ADD COLUMN "effective_to" date;--> statement-breakpoint
ALTER TABLE "material_planning_policies" ADD CONSTRAINT "material_planning_policies_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_planning_policies" ADD CONSTRAINT "material_planning_policies_supplier_fk" FOREIGN KEY ("tenant_id","preferred_supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "material_planning_policies_one_version" ON "material_planning_policies" USING btree ("tenant_id","company_id",coalesce("plant_id", '00000000-0000-0000-0000-000000000000'::uuid),coalesce("item_id"::text, "item_type"),"effective_from") WHERE "material_planning_policies"."status" = 'active';--> statement-breakpoint
CREATE INDEX "material_planning_policies_item" ON "material_planning_policies" USING btree ("tenant_id","item_id");--> statement-breakpoint
ALTER TABLE "material_planning_policies" ADD CONSTRAINT "material_planning_policies_one_subject" CHECK (("material_planning_policies"."item_id" is null) <> ("material_planning_policies"."item_type" is null));--> statement-breakpoint
ALTER TABLE "material_planning_policies" ADD CONSTRAINT "material_planning_policies_no_type_reorder" CHECK ("material_planning_policies"."item_id" is not null or ("material_planning_policies"."reorder_point" is null and "material_planning_policies"."reorder_qty" is null));--> statement-breakpoint
ALTER TABLE "material_planning_policies" ADD CONSTRAINT "material_planning_policies_figures" CHECK (coalesce("material_planning_policies"."reorder_point", 0) >= 0 and coalesce("material_planning_policies"."reorder_qty", 0) >= 0 and coalesce("material_planning_policies"."safety_stock", 0) >= 0 and coalesce("material_planning_policies"."moq", 0) >= 0 and coalesce("material_planning_policies"."pack_multiple", 1) > 0 and coalesce("material_planning_policies"."lead_time_days", 0) between 0 and 365 and "material_planning_policies"."status" in ('active', 'deleted'));--> statement-breakpoint
ALTER TABLE "material_planning_policies" ADD CONSTRAINT "material_planning_policies_buying_type" CHECK ("material_planning_policies"."buying_type" is null or "material_planning_policies"."buying_type" in ('job_specific', 'common_stock', 'replenishment'));--> statement-breakpoint
ALTER TABLE "material_planning_policies" ADD CONSTRAINT "material_planning_policies_dates" CHECK ("material_planning_policies"."effective_to" is null or "material_planning_policies"."effective_to" >= "material_planning_policies"."effective_from");
