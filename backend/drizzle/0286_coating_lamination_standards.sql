-- The coating and lamination film masters of the owner's coating and lamination document (owner 2026-12-12,
-- "everything from the PDF"): its coating master table and its lamination film table, as Master › Coating &
-- Lamination. Each row's stock item and the process options (Coating / Lamination) whose jobs take it are chosen there.
-- Filled with the document's own rows for each company; the factory changes them on the screen.
CREATE TABLE "coating_standards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"covers" text DEFAULT 'full' NOT NULL,
	"coated_gsm" numeric(6, 2) NOT NULL,
	"uncoated_gsm" numeric(6, 2) NOT NULL,
	"wastage_pct" numeric(5, 2) DEFAULT '0' NOT NULL,
	"dead_load_kg" numeric(8, 3) DEFAULT '0' NOT NULL,
	"item_id" uuid,
	"option_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coating_standards_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "coating_standards_status" CHECK ("status" in (0, 1)),
	CONSTRAINT "coating_standards_covers" CHECK ("covers" in ('full', 'outside_gloss')),
	CONSTRAINT "coating_standards_figures" CHECK ("coated_gsm" > 0 and "coated_gsm" <= 200 and "uncoated_gsm" > 0 and "uncoated_gsm" <= 200 and "wastage_pct" >= 0 and "wastage_pct" <= 100 and "dead_load_kg" >= 0 and "dead_load_kg" <= 1000)
);
--> statement-breakpoint
CREATE TABLE "lamination_film_standards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"microns" numeric(6, 2) NOT NULL,
	"density" numeric(5, 3) NOT NULL,
	"spoilage_pct" numeric(5, 2) DEFAULT '0' NOT NULL,
	"setup_kg" numeric(8, 3) DEFAULT '0' NOT NULL,
	"wet_glue_gsm" numeric(6, 2) DEFAULT '0' NOT NULL,
	"film_item_id" uuid,
	"glue_item_id" uuid,
	"option_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lamination_film_standards_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "lamination_film_standards_status" CHECK ("status" in (0, 1)),
	CONSTRAINT "lamination_film_standards_figures" CHECK ("microns" > 0 and "microns" <= 500 and "density" > 0 and "density" <= 5 and "spoilage_pct" >= 0 and "spoilage_pct" <= 100 and "setup_kg" >= 0 and "setup_kg" <= 1000 and "wet_glue_gsm" >= 0 and "wet_glue_gsm" <= 200)
);
--> statement-breakpoint
ALTER TABLE "coating_standards" ADD CONSTRAINT "coating_standards_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coating_standards" ADD CONSTRAINT "coating_standards_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lamination_film_standards" ADD CONSTRAINT "lamination_film_standards_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lamination_film_standards" ADD CONSTRAINT "lamination_film_standards_film_item_fk" FOREIGN KEY ("tenant_id","film_item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lamination_film_standards" ADD CONSTRAINT "lamination_film_standards_glue_item_fk" FOREIGN KEY ("tenant_id","glue_item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "coating_standards_tenant_name" ON "coating_standards" USING btree ("tenant_id",lower("name"));--> statement-breakpoint
CREATE INDEX "coating_standards_item_id_fk_idx" ON "coating_standards" USING btree ("tenant_id","item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "lamination_film_standards_tenant_name" ON "lamination_film_standards" USING btree ("tenant_id",lower("name"));--> statement-breakpoint
CREATE INDEX "lamination_film_standards_film_item_id_fk_idx" ON "lamination_film_standards" USING btree ("tenant_id","film_item_id");--> statement-breakpoint
CREATE INDEX "lamination_film_standards_glue_item_id_fk_idx" ON "lamination_film_standards" USING btree ("tenant_id","glue_item_id");--> statement-breakpoint
CREATE TRIGGER "coating_standards_updated_at" BEFORE UPDATE ON "coating_standards" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER "lamination_film_standards_updated_at" BEFORE UPDATE ON "lamination_film_standards" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER "coating_standards_option_ids_exist" BEFORE INSERT OR UPDATE OF "option_ids" ON "coating_standards" FOR EACH ROW EXECUTE FUNCTION "ids_exist"('option_ids', 'uuid[]', 'process_options', 'coating');--> statement-breakpoint
CREATE TRIGGER "lamination_film_standards_option_ids_exist" BEFORE INSERT OR UPDATE OF "option_ids" ON "lamination_film_standards" FOR EACH ROW EXECUTE FUNCTION "ids_exist"('option_ids', 'uuid[]', 'process_options', 'lamination');--> statement-breakpoint
-- The document's coating master rows (its drip-off: a primer over the sheet less its gloss, and a gloss topcoat)
INSERT INTO "coating_standards" ("tenant_id", "name", "covers", "coated_gsm", "uncoated_gsm", "wastage_pct", "dead_load_kg", "created_at")
SELECT t.id, v.name, v.covers, v.coated, v.uncoated, v.wastage, v.dead_load, now() + v.n * interval '1 millisecond'
FROM "tenants" t CROSS JOIN (VALUES
	(1, 'Full Gloss UV Coating', 'full', 4.50, 7.50, 5.00, 3.00),
	(2, 'Full Matte UV Coating', 'full', 5.20, 8.20, 5.00, 3.00),
	(3, 'Aqueous Coating (Gloss)', 'full', 5.00, 7.50, 5.00, 3.50),
	(4, 'Aqueous Coating (Matte)', 'full', 6.20, 9.20, 5.00, 3.50),
	(5, 'UV Drip-Off - Matte Primer', 'outside_gloss', 1.60, 2.50, 5.00, 1.25),
	(6, 'UV Drip-Off - Gloss Topcoat', 'full', 4.80, 7.00, 5.00, 3.00)
) AS v(n, name, covers, coated, uncoated, wastage, dead_load);--> statement-breakpoint
-- The document's film rows: running spoilage 3% (its × 1.03) and 1.5 Kg threading each
INSERT INTO "lamination_film_standards" ("tenant_id", "name", "microns", "density", "spoilage_pct", "setup_kg", "wet_glue_gsm", "created_at")
SELECT t.id, v.name, v.microns, v.density, 3.00, 1.50, v.glue, now() + v.n * interval '1 millisecond'
FROM "tenants" t CROSS JOIN (VALUES
	(1, '12 Mic Gloss BOPP (Wet)', 12.0, 0.910, 13.50),
	(2, '15 Mic Matte BOPP (Wet)', 15.0, 0.910, 14.50),
	(3, '24 Mic Thermal Matte BOPP', 24.0, 0.960, 0.00),
	(4, '12 Mic Metallized PET (Wet)', 12.0, 1.400, 15.00)
) AS v(n, name, microns, density, glue);--> statement-breakpoint
ALTER TABLE "coating_standards" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "coating_standards" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "coating_standards" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "lamination_film_standards" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "lamination_film_standards" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "lamination_film_standards" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
