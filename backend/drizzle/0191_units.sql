-- Units of measure become a master (Master › Units; ERPNext: UOM), as the owner asked for every list (2026-11-21: "all the
-- thing from the master"): the list was code (modules/masters/domain/units UNITS, with the screens' units per item type
-- and other spellings in compat old-enums). Each company is given the list the code had, with its words, decimals,
-- other spellings and item types, so nothing changes on the day; a role gets the units' rights as it holds the item
-- master's. Documents and items keep a unit by its code, which never changes once made.
CREATE TABLE "units" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"label" text NOT NULL,
	"decimals" integer DEFAULT 0 NOT NULL,
	"aliases" text[] DEFAULT '{}'::text[] NOT NULL,
	"item_types" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "units_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "units_status" CHECK ("units"."status" in (0, 1)),
	CONSTRAINT "units_decimals" CHECK ("units"."decimals" between 0 and 6)
);--> statement-breakpoint
ALTER TABLE "units" ADD CONSTRAINT "units_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "units_tenant_code" ON "units" USING btree ("tenant_id",lower("code"));--> statement-breakpoint
ALTER TABLE "units" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "units" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "units" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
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
  ON CONFLICT DO NOTHING;--> statement-breakpoint
UPDATE "roles" r SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest(r."permissions" || ARRAY(
    SELECT 'unit_' || substr(x, length('item_') + 1) FROM unnest(r."permissions") AS x WHERE x in ('item_read', 'item_create', 'item_update')
  )) AS p
), "updated_at" = now()
WHERE r."permissions" && ARRAY['item_read', 'item_create', 'item_update']::text[];
