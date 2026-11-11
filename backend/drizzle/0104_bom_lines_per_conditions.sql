CREATE TABLE "bom_applicability_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"line_id" uuid,
	"gsm_from" integer,
	"gsm_to" integer,
	"paper_type_id" uuid,
	"process_side" text,
	"box_style" text,
	CONSTRAINT "bom_applicability_rules_gsm" CHECK (coalesce("bom_applicability_rules"."gsm_from", 1) >= 1 and coalesce("bom_applicability_rules"."gsm_to", "bom_applicability_rules"."gsm_from", 1) >= coalesce("bom_applicability_rules"."gsm_from", 1)),
	CONSTRAINT "bom_applicability_rules_side" CHECK ("bom_applicability_rules"."process_side" is null or "bom_applicability_rules"."process_side" in ('front', 'back', 'both'))
);
--> statement-breakpoint
ALTER TABLE "bom_material_lines" DROP CONSTRAINT "bom_material_lines_basis";--> statement-breakpoint
ALTER TABLE "bom_material_lines" ADD COLUMN "rate_per" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "material_rules" ADD COLUMN "rate_per" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "bom_applicability_rules" ADD CONSTRAINT "bom_applicability_rules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_applicability_rules" ADD CONSTRAINT "bom_applicability_rules_version_fk" FOREIGN KEY ("tenant_id","version_id") REFERENCES "public"."bom_versions"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_applicability_rules" ADD CONSTRAINT "bom_applicability_rules_line_fk" FOREIGN KEY ("tenant_id","line_id") REFERENCES "public"."bom_material_lines"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_applicability_rules" ADD CONSTRAINT "bom_applicability_rules_paper_fk" FOREIGN KEY ("tenant_id","paper_type_id") REFERENCES "public"."paper_types"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bom_applicability_rules_one" ON "bom_applicability_rules" USING btree ("version_id",coalesce("line_id", '00000000-0000-0000-0000-000000000000'::uuid));--> statement-breakpoint
ALTER TABLE "bom_material_lines" ADD CONSTRAINT "bom_material_lines_calculated" CHECK ("bom_material_lines"."basis" <> 'job_calculated' or "bom_material_lines"."quantity" is null);--> statement-breakpoint
ALTER TABLE "bom_material_lines" ADD CONSTRAINT "bom_material_lines_rate_per" CHECK ("bom_material_lines"."rate_per" in (1, 1000));--> statement-breakpoint
ALTER TABLE "bom_material_lines" ADD CONSTRAINT "bom_material_lines_basis" CHECK ("bom_material_lines"."basis" in ('per_sheet', 'per_sqm', 'per_piece', 'per_plate', 'per_impression', 'fixed_setup', 'per_kg', 'job_calculated'));--> statement-breakpoint
ALTER TABLE "material_rules" ADD CONSTRAINT "material_rules_rate_per" CHECK ("material_rules"."rate_per" in (1, 1000));--> statement-breakpoint
ALTER TABLE "bom_applicability_rules" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "bom_applicability_rules" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "bom_applicability_rules"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
