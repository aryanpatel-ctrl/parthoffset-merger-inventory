-- Units of measure kept by the database (audit BACKEND-SHARED-07; ERPNext: an item's units are links to UOM, and the
-- UOM Conversion Factor master):
--   1. every company has its units: the starting list for a company made after 0191 (and, by a trigger, for every new
--      company from now on, whoever makes it: the app, the data move or a script); a unit an item names in another
--      spelling takes the unit's code; one the list lacks is added inactive (3 decimals, as the code read it)
--   2. an item's stock unit, rate unit and purchase units are links to Master › Units: a unit can't vanish under an item
--   3. Master › Unit Conversions: a company's conversions between two units (1 from = factor × to), read only when an
--      item has no conversion of its own. It starts with the two that are physics (1 g = 0.001 Kg, 1 ml = 0.001 Ltr):
--      no item is bought or counted in g or ml today without its own conversion, so nothing that works today changes

-- 1. Every company's units
INSERT INTO "units" ("tenant_id", "code", "label", "decimals", "aliases", "item_types")
  SELECT t.id, u.code, u.label, u.decimals, u.aliases, u.item_types FROM "tenants" t
  CROSS JOIN (VALUES
    ('Sheets', 'Sheets', 0, ARRAY['sheet', 'sht', 'shts'], ARRAY['paper']),
    ('Ream', 'Ream', 3, ARRAY['reams'], ARRAY['paper']),
    ('Kg', 'Kg', 3, ARRAY['kgs', 'kilogram', 'kilograms'], ARRAY['paper', 'ink', 'packing']),
    ('g', 'g (gram)', 0, ARRAY['gm', 'gms', 'gram', 'grams'], ARRAY['ink']),
    ('Ltr', 'Ltr (litre)', 3, ARRAY['l', 'litre', 'liter', 'litres', 'liters'], ARRAY['ink']),
    ('ml', 'ml (millilitre)', 0, ARRAY[]::text[], ARRAY['ink']),
    ('Nos', 'Nos', 0, ARRAY['no'], ARRAY[]::text[]),
    ('Pcs', 'Pcs', 0, ARRAY['pc', 'piece', 'pieces', 'unit', 'units', 'each'], ARRAY['ink', 'films', 'packing']),
    ('Box', 'Box', 0, ARRAY['boxes'], ARRAY['packing']),
    ('Pkt', 'Pkt', 0, ARRAY['packet'], ARRAY[]::text[]),
    ('Roll', 'Roll', 0, ARRAY['rolls'], ARRAY['films', 'packing']),
    ('Mtr', 'Mtr (metre)', 2, ARRAY['m', 'meter', 'metre', 'meters', 'metres'], ARRAY['films', 'packing']),
    ('Sqm', 'sq m', 3, ARRAY[]::text[], ARRAY['films']),
    ('Set', 'Set', 0, ARRAY[]::text[], ARRAY[]::text[])
  ) AS u(code, label, decimals, aliases, item_types)
  WHERE NOT EXISTS (SELECT 1 FROM "units" x WHERE x.tenant_id = t.id)
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- A unit the company's list lacks (in no spelling: not a unit's code in any case, nor one of its other spellings): added
-- inactive (what has it keeps it; no new item is offered it). One unit for all its cases (Foo and foo are one unit, the
-- spelling first in order); the items then take its code below
INSERT INTO "units" ("tenant_id", "code", "label", "decimals", "status")
  SELECT DISTINCT ON (x.tenant_id, lower(x.code)) x.tenant_id, x.code, x.code, 3, 0 FROM (
    SELECT "tenant_id", btrim("stock_uom") AS code FROM "items"
    UNION ALL SELECT "tenant_id", btrim("rate_uom") FROM "items" WHERE "rate_uom" IS NOT NULL
    UNION ALL SELECT "tenant_id", btrim("uom") FROM "item_uoms"
  ) x
  WHERE NOT EXISTS (SELECT 1 FROM "units" u WHERE u.tenant_id = x.tenant_id AND (lower(u.code) = lower(x.code) OR lower(x.code) = ANY(u.aliases)))
  ORDER BY x.tenant_id, lower(x.code), x.code
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- A unit named in another spelling or case (kgs, kg, Foo for foo): the unit's code. Where two units could be meant, the
-- one with that very code first, then the same code in another case, then another spelling
UPDATE "items" i SET "stock_uom" = r.code FROM (
  SELECT DISTINCT ON (x.id) x.id, u.code FROM "items" x
    JOIN "units" u ON u.tenant_id = x.tenant_id AND (lower(u.code) = lower(btrim(x."stock_uom")) OR lower(btrim(x."stock_uom")) = ANY(u.aliases))
  ORDER BY x.id, u.code = btrim(x."stock_uom") DESC, lower(u.code) = lower(btrim(x."stock_uom")) DESC, u.code
) r WHERE r.id = i.id AND i."stock_uom" <> r.code;
--> statement-breakpoint
UPDATE "items" i SET "rate_uom" = r.code FROM (
  SELECT DISTINCT ON (x.id) x.id, u.code FROM "items" x
    JOIN "units" u ON u.tenant_id = x.tenant_id AND (lower(u.code) = lower(btrim(x."rate_uom")) OR lower(btrim(x."rate_uom")) = ANY(u.aliases))
  ORDER BY x.id, u.code = btrim(x."rate_uom") DESC, lower(u.code) = lower(btrim(x."rate_uom")) DESC, u.code
) r WHERE r.id = i.id AND i."rate_uom" <> r.code;
--> statement-breakpoint
-- An item's purchase units, each to its unit's code. The same unit twice on one item (kg and Kg, kgs and KG): one row
-- stays, the one already in the code's spelling, else the first; the others go first, so no two rows meet on the code
DELETE FROM "item_uoms" iu USING (
  SELECT m.item_id, m."uom", row_number() OVER (PARTITION BY m.item_id, m.code ORDER BY m."uom" = m.code DESC, m."uom") AS n FROM (
    SELECT DISTINCT ON (x.item_id, x."uom") x.item_id, x."uom", u.code FROM "item_uoms" x
      JOIN "units" u ON u.tenant_id = x.tenant_id AND (lower(u.code) = lower(btrim(x."uom")) OR lower(btrim(x."uom")) = ANY(u.aliases))
    ORDER BY x.item_id, x."uom", u.code = btrim(x."uom") DESC, lower(u.code) = lower(btrim(x."uom")) DESC, u.code
  ) m
) d WHERE d.item_id = iu.item_id AND d."uom" = iu."uom" AND d.n > 1;
--> statement-breakpoint
UPDATE "item_uoms" iu SET "uom" = m.code FROM (
    SELECT DISTINCT ON (x.item_id, x."uom") x.item_id, x."uom", u.code FROM "item_uoms" x
      JOIN "units" u ON u.tenant_id = x.tenant_id AND (lower(u.code) = lower(btrim(x."uom")) OR lower(btrim(x."uom")) = ANY(u.aliases))
    ORDER BY x.item_id, x."uom", u.code = btrim(x."uom") DESC, lower(u.code) = lower(btrim(x."uom")) DESC, u.code
  ) m
  WHERE m.item_id = iu.item_id AND m."uom" = iu."uom" AND iu."uom" <> m.code;
--> statement-breakpoint

-- 2. Items link their units
ALTER TABLE "units" ADD CONSTRAINT "units_tenant_code_key" UNIQUE("tenant_id","code");
--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_stock_uom_fk" FOREIGN KEY ("tenant_id","stock_uom") REFERENCES "public"."units"("tenant_id","code") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_rate_uom_fk" FOREIGN KEY ("tenant_id","rate_uom") REFERENCES "public"."units"("tenant_id","code") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "item_uoms" ADD CONSTRAINT "item_uoms_uom_fk" FOREIGN KEY ("tenant_id","uom") REFERENCES "public"."units"("tenant_id","code") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint

-- 3. Master › Unit Conversions
CREATE TABLE "unit_conversions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"from_code" text NOT NULL,
	"to_code" text NOT NULL,
	"factor" numeric(18, 6) NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "unit_conversions_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "unit_conversions_pair" UNIQUE("tenant_id","from_code","to_code"),
	CONSTRAINT "unit_conversions_factor" CHECK ("unit_conversions"."factor" > 0),
	CONSTRAINT "unit_conversions_two_units" CHECK ("unit_conversions"."from_code" <> "unit_conversions"."to_code")
);
--> statement-breakpoint
ALTER TABLE "unit_conversions" ADD CONSTRAINT "unit_conversions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "unit_conversions" ADD CONSTRAINT "unit_conversions_from_fk" FOREIGN KEY ("tenant_id","from_code") REFERENCES "public"."units"("tenant_id","code") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "unit_conversions" ADD CONSTRAINT "unit_conversions_to_fk" FOREIGN KEY ("tenant_id","to_code") REFERENCES "public"."units"("tenant_id","code") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- One conversion a pair of units, either way round (g → Kg, or Kg → g: never both)
CREATE UNIQUE INDEX "unit_conversions_one_way" ON "unit_conversions" USING btree ("tenant_id",least("from_code", "to_code"),greatest("from_code", "to_code"));
--> statement-breakpoint
ALTER TABLE "unit_conversions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "unit_conversions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "unit_conversions" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
INSERT INTO "unit_conversions" ("tenant_id", "from_code", "to_code", "factor")
  SELECT f.tenant_id, f.code, t.code, c.factor FROM (VALUES ('g', 'Kg', 0.001), ('ml', 'Ltr', 0.001)) AS c(from_code, to_code, factor)
  JOIN "units" f ON f.code = c.from_code
  JOIN "units" t ON t.tenant_id = f.tenant_id AND t.code = c.to_code
  ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- 1 (on). A new company gets the starting units and conversions as it is made (its own rows: the trigger acts as the
-- company, then puts back whom the transaction acted as)
CREATE FUNCTION "tenant_starting_units"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  was text := current_setting('app.tenant_id', true);
BEGIN
  PERFORM set_config('app.tenant_id', NEW.id::text, true);
  INSERT INTO "public"."units" ("tenant_id", "code", "label", "decimals", "aliases", "item_types")
    SELECT NEW.id, u.code, u.label, u.decimals, u.aliases, u.item_types FROM (VALUES
      ('Sheets', 'Sheets', 0, ARRAY['sheet', 'sht', 'shts'], ARRAY['paper']),
      ('Ream', 'Ream', 3, ARRAY['reams'], ARRAY['paper']),
      ('Kg', 'Kg', 3, ARRAY['kgs', 'kilogram', 'kilograms'], ARRAY['paper', 'ink', 'packing']),
      ('g', 'g (gram)', 0, ARRAY['gm', 'gms', 'gram', 'grams'], ARRAY['ink']),
      ('Ltr', 'Ltr (litre)', 3, ARRAY['l', 'litre', 'liter', 'litres', 'liters'], ARRAY['ink']),
      ('ml', 'ml (millilitre)', 0, ARRAY[]::text[], ARRAY['ink']),
      ('Nos', 'Nos', 0, ARRAY['no'], ARRAY[]::text[]),
      ('Pcs', 'Pcs', 0, ARRAY['pc', 'piece', 'pieces', 'unit', 'units', 'each'], ARRAY['ink', 'films', 'packing']),
      ('Box', 'Box', 0, ARRAY['boxes'], ARRAY['packing']),
      ('Pkt', 'Pkt', 0, ARRAY['packet'], ARRAY[]::text[]),
      ('Roll', 'Roll', 0, ARRAY['rolls'], ARRAY['films', 'packing']),
      ('Mtr', 'Mtr (metre)', 2, ARRAY['m', 'meter', 'metre', 'meters', 'metres'], ARRAY['films', 'packing']),
      ('Sqm', 'sq m', 3, ARRAY[]::text[], ARRAY['films']),
      ('Set', 'Set', 0, ARRAY[]::text[], ARRAY[]::text[])
    ) AS u(code, label, decimals, aliases, item_types)
    ON CONFLICT DO NOTHING;
  INSERT INTO "public"."unit_conversions" ("tenant_id", "from_code", "to_code", "factor")
    VALUES (NEW.id, 'g', 'Kg', 0.001), (NEW.id, 'ml', 'Ltr', 0.001)
    ON CONFLICT DO NOTHING;
  PERFORM set_config('app.tenant_id', coalesce(was, ''), true);
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "tenants_starting_units" AFTER INSERT ON "tenants" FOR EACH ROW EXECUTE FUNCTION "tenant_starting_units"();
