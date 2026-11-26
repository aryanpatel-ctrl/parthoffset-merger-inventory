-- Owner 2026-11-21: nothing on the order form is written in code; everything comes from its master.
--   categories.process_form    which process selection a category's order shows (was decided from its name)
--   paper_types.allows_binding a calendar's binding is offered on this paper (was a list of paper names)
--   process_options.role       a lamination that is a base (Silver) or a finish over one (Thermal, Velvet)
--   process_options.category_ids  the categories an option is offered for (none: every category)
--   process options of kinds emboss_type (Brand Name, Brail, Picture) and foil_type (silver, golden …): were written in the form
--   sales_order_bookings.emboss_type_ids  the emboss types an SOB chose (the platform kept only yes / no)
-- Each is filled from the names the code used, so nothing changes on the day.
ALTER TABLE "categories" ADD COLUMN "process_form" text DEFAULT 'general' NOT NULL;--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_process_form" CHECK ("process_form" in ('general', 'box', 'catch_cover', 'label', 'brochure', 'leaflet', 'calendar'));--> statement-breakpoint
UPDATE "categories" SET "process_form" = CASE lower(trim("name"))
  WHEN 'box' THEN 'box' WHEN 'catch cover' THEN 'catch_cover' WHEN 'label' THEN 'label' WHEN 'brochure' THEN 'brochure' WHEN 'leaflet' THEN 'leaflet'
  WHEN 'wall calendar' THEN 'calendar' WHEN 'table calendar' THEN 'calendar' WHEN 'visual - ad' THEN 'calendar' ELSE 'general' END;--> statement-breakpoint
ALTER TABLE "paper_types" ADD COLUMN "allows_binding" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "paper_types" SET "allows_binding" = true WHERE lower(trim("name")) in ('art card', 'art paper', 'fbb', 'texture paper');--> statement-breakpoint
ALTER TABLE "process_options" ADD COLUMN "role" text;--> statement-breakpoint
ALTER TABLE "process_options" ADD CONSTRAINT "process_options_role" CHECK ("role" is null or ("kind" = 'lamination' and "role" in ('base', 'finish')));--> statement-breakpoint
ALTER TABLE "process_options" ADD COLUMN "category_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
UPDATE "process_options" SET "role" = 'base' WHERE "kind" = 'lamination' AND lower(trim("name")) in ('silver', '3d silver');--> statement-breakpoint
UPDATE "process_options" SET "role" = 'finish' WHERE "kind" = 'lamination' AND lower(trim("name")) in ('gloss thermal', 'matte thermal', 'velvet');--> statement-breakpoint
-- The bindings the form offered, each for the categories it offered them on (a tenant with order masters only)
INSERT INTO "process_options" ("tenant_id", "kind", "name")
  SELECT t.tenant_id, 'binding', b.name FROM (SELECT DISTINCT tenant_id FROM "categories") t
  CROSS JOIN (VALUES ('Spiral Binding'), ('Wire-O Binding'), ('Hard Board Binding'), ('Tin Patti Binding'), ('Back to Back'), ('Center Pin'), ('Side Pin'), ('Stiching')) AS b(name)
  WHERE NOT EXISTS (SELECT 1 FROM "process_options" o WHERE o.tenant_id = t.tenant_id AND o.kind = 'binding' AND lower(o.name) = lower(b.name));--> statement-breakpoint
UPDATE "process_options" o SET "category_ids" = coalesce((SELECT array_agg(c.id) FROM "categories" c WHERE c.tenant_id = o.tenant_id AND c.process_form = 'calendar'), '{}')
  WHERE o.kind = 'binding' AND lower(o.name) in ('spiral binding', 'wire-o binding', 'hard board binding', 'tin patti binding');--> statement-breakpoint
UPDATE "process_options" o SET "category_ids" = coalesce((SELECT array_agg(c.id) FROM "categories" c WHERE c.tenant_id = o.tenant_id AND c.process_form = 'brochure'), '{}')
  WHERE o.kind = 'binding' AND lower(o.name) in ('back to back', 'center pin', 'side pin', 'stiching');--> statement-breakpoint
INSERT INTO "process_options" ("tenant_id", "kind", "name")
  SELECT t.tenant_id, 'pesting', p.name FROM (SELECT DISTINCT tenant_id FROM "categories") t
  CROSS JOIN (VALUES ('Side'), ('Bottom'), ('Side+Bottom'), ('Four Corner'), ('Pocket Type')) AS p(name)
  WHERE NOT EXISTS (SELECT 1 FROM "process_options" o WHERE o.tenant_id = t.tenant_id AND o.kind = 'pesting' AND lower(o.name) = lower(p.name));--> statement-breakpoint
INSERT INTO "process_options" ("tenant_id", "kind", "name")
  SELECT t.tenant_id, 'emboss_type', e.name FROM (SELECT DISTINCT tenant_id FROM "categories") t
  CROSS JOIN (VALUES ('Brand Name'), ('Brail'), ('Picture')) AS e(name)
  WHERE NOT EXISTS (SELECT 1 FROM "process_options" o WHERE o.tenant_id = t.tenant_id AND o.kind = 'emboss_type' AND lower(o.name) = lower(e.name));--> statement-breakpoint
INSERT INTO "process_options" ("tenant_id", "kind", "name")
  SELECT t.tenant_id, 'lamination', l.name FROM (SELECT DISTINCT tenant_id FROM "categories") t
  CROSS JOIN (VALUES ('Gloss'), ('Gloss Thermal'), ('Matte'), ('Matte Thermal'), ('Silver'), ('Golden'), ('Pearl'), ('3D Silver'), ('3D Transparent'), ('Velvet')) AS l(name)
  WHERE NOT EXISTS (SELECT 1 FROM "process_options" o WHERE o.tenant_id = t.tenant_id AND o.kind = 'lamination' AND lower(o.name) = lower(l.name));--> statement-breakpoint
UPDATE "process_options" SET "role" = 'base' WHERE "kind" = 'lamination' AND "role" IS NULL AND lower(trim("name")) in ('silver', '3d silver');--> statement-breakpoint
UPDATE "process_options" SET "role" = 'finish' WHERE "kind" = 'lamination' AND "role" IS NULL AND lower(trim("name")) in ('gloss thermal', 'matte thermal', 'velvet');--> statement-breakpoint
INSERT INTO "process_options" ("tenant_id", "kind", "name")
  SELECT t.tenant_id, 'foil_type', f.name FROM (SELECT DISTINCT tenant_id FROM "categories") t
  CROSS JOIN (VALUES ('silver'), ('golden'), ('dotted'), ('red'), ('pink'), ('blue'), ('green')) AS f(name)
  WHERE NOT EXISTS (SELECT 1 FROM "process_options" o WHERE o.tenant_id = t.tenant_id AND o.kind = 'foil_type' AND lower(o.name) = lower(f.name));--> statement-breakpoint
ALTER TABLE "sales_order_bookings" ADD COLUMN "emboss_type_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;
