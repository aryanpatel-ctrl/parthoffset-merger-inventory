-- Item Tax Template and GST HSN Code (ERPNext: Item Tax Template; india_compliance's GST HSN Code with its taxes rows;
-- Item.taxes; report 2026-12-01 item 11). A purchase line's GST comes from a tax template, found as ERPNext's
-- get_item_tax_template finds it: the item's own taxes valid on the date, else its item group's (up the tree, 0212), else
-- its HSN code's, else the setting purchasing.default_gst_percent (modules/masters/item-tax.service).
--   item_tax_templates: title once per company, gst_rate (a rate slab), gst_treatment (Taxable, Nil-Rated, Exempted,
--     Non-GST: one that is not Taxable is 0%), disabled (never deleted). Every company starts with GST 0% (Nil-Rated),
--     5%, 12%, 18%, 28% (and by a trigger each new one)
--   hsn_codes: hsn_code once per company (4, 6 or 8 digits), description, disabled; hsn_code_taxes its taxes rows
--   item_taxes: an item's taxes rows (Item.taxes). A taxes row: a template and the date it is valid from (none: always);
--     one row per date (the latest valid on a date is the one)
--   items.gst_rate goes: an item that had a rate gets an item_taxes row of its rate's template (none had one but 5 of 3,716
--     in dev); one with none keeps the setting (today's behaviour). An HSN code gets no taxes rows of its own (the same:
--     its items keep what they had); the owner sets them on Master › GST HSN Code
--   items.hsn_code links the master by the code (documents keep the code): a code typed with dots or spaces ("4810.00")
--     is kept as its digits when they are 4, 6 or 8, any other is taken off (a NOTICE). An item written with a code the
--     master lacks adds it (the data move, a script; the app adds it first, or refuses it: masters.add_typed_values)
--   Rights itemTaxTemplate_* and hsn_* (read, create, update) to every role that holds the item master's

CREATE TABLE "item_tax_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"title" text NOT NULL,
	"gst_rate" numeric(5, 2) NOT NULL,
	"gst_treatment" text DEFAULT 'Taxable' NOT NULL,
	"disabled" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_tax_templates_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "item_tax_templates_title" CHECK ("item_tax_templates"."title" = btrim("item_tax_templates"."title") and length("item_tax_templates"."title") between 1 and 140),
	CONSTRAINT "item_tax_templates_gst_rate" CHECK ("item_tax_templates"."gst_rate" in (0, 0.25, 3, 5, 12, 18, 28, 40)),
	CONSTRAINT "item_tax_templates_gst_treatment" CHECK ("item_tax_templates"."gst_treatment" in ('Taxable', 'Nil-Rated', 'Exempted', 'Non-GST')),
	CONSTRAINT "item_tax_templates_untaxed_zero" CHECK ("item_tax_templates"."gst_treatment" = 'Taxable' or "item_tax_templates"."gst_rate" = 0)
);
--> statement-breakpoint
ALTER TABLE "item_tax_templates" ADD CONSTRAINT "item_tax_templates_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "item_tax_templates_tenant_title" ON "item_tax_templates" USING btree ("tenant_id",lower("title"));
--> statement-breakpoint
CREATE TRIGGER "item_tax_templates_updated_at" BEFORE UPDATE ON "item_tax_templates" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "item_tax_templates" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "item_tax_templates" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "item_tax_templates" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE FUNCTION "starting_item_tax_templates"(tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO "public"."item_tax_templates" ("tenant_id", "title", "gst_rate", "gst_treatment")
    SELECT tenant, t.title, t.rate, t.treatment FROM (VALUES ('GST 0%', 0, 'Nil-Rated'), ('GST 5%', 5, 'Taxable'), ('GST 12%', 12, 'Taxable'), ('GST 18%', 18, 'Taxable'), ('GST 28%', 28, 'Taxable'))
      AS t(title, rate, treatment)
  ON CONFLICT DO NOTHING
$$;
--> statement-breakpoint
SELECT starting_item_tax_templates(t.id) FROM "tenants" t;
--> statement-breakpoint
CREATE FUNCTION "tenant_starting_item_tax_templates"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  was text := current_setting('app.tenant_id', true);
BEGIN
  PERFORM set_config('app.tenant_id', NEW.id::text, true);
  PERFORM starting_item_tax_templates(NEW.id);
  PERFORM set_config('app.tenant_id', coalesce(was, ''), true);
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "tenants_starting_item_tax_templates" AFTER INSERT ON "tenants" FOR EACH ROW EXECUTE FUNCTION "tenant_starting_item_tax_templates"();
--> statement-breakpoint
CREATE TABLE "hsn_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"hsn_code" text NOT NULL,
	"description" text,
	"disabled" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hsn_codes_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "hsn_codes_tenant_code" UNIQUE("tenant_id","hsn_code"),
	CONSTRAINT "hsn_codes_code" CHECK ("hsn_codes"."hsn_code" ~ '^\d{4}(\d{2}(\d{2})?)?$')
);
--> statement-breakpoint
ALTER TABLE "hsn_codes" ADD CONSTRAINT "hsn_codes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE TRIGGER "hsn_codes_updated_at" BEFORE UPDATE ON "hsn_codes" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "hsn_codes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "hsn_codes" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "hsn_codes" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- The taxes rows of an HSN code and of an item (ERPNext: Item Tax, the child of Item, Item Group and GST HSN Code)
CREATE TABLE "hsn_code_taxes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"hsn_code_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"item_tax_template_id" uuid NOT NULL,
	"valid_from" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hsn_code_taxes_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "hsn_code_taxes_line_no_positive" CHECK ("hsn_code_taxes"."line_no" > 0)
);
--> statement-breakpoint
ALTER TABLE "hsn_code_taxes" ADD CONSTRAINT "hsn_code_taxes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "hsn_code_taxes" ADD CONSTRAINT "hsn_code_taxes_hsn_fk" FOREIGN KEY ("tenant_id","hsn_code_id") REFERENCES "public"."hsn_codes"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "hsn_code_taxes" ADD CONSTRAINT "hsn_code_taxes_template_fk" FOREIGN KEY ("tenant_id","item_tax_template_id") REFERENCES "public"."item_tax_templates"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "hsn_code_taxes_hsn_code_id_fk_idx" ON "hsn_code_taxes" USING btree ("tenant_id","hsn_code_id");
--> statement-breakpoint
CREATE INDEX "hsn_code_taxes_item_tax_template_id_fk_idx" ON "hsn_code_taxes" USING btree ("tenant_id","item_tax_template_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "hsn_code_taxes_one_per_date" ON "hsn_code_taxes" USING btree ("hsn_code_id",coalesce("valid_from", '0001-01-01'::date));
--> statement-breakpoint
CREATE UNIQUE INDEX "hsn_code_taxes_line_no" ON "hsn_code_taxes" USING btree ("hsn_code_id","line_no");
--> statement-breakpoint
CREATE TRIGGER "hsn_code_taxes_line_no" BEFORE INSERT ON "hsn_code_taxes" FOR EACH ROW EXECUTE FUNCTION "next_line_no"('hsn_code_id');
--> statement-breakpoint
CREATE TRIGGER "hsn_code_taxes_updated_at" BEFORE UPDATE ON "hsn_code_taxes" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "hsn_code_taxes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "hsn_code_taxes" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "hsn_code_taxes" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE TABLE "item_taxes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"item_tax_template_id" uuid NOT NULL,
	"valid_from" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_taxes_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "item_taxes_line_no_positive" CHECK ("item_taxes"."line_no" > 0)
);
--> statement-breakpoint
ALTER TABLE "item_taxes" ADD CONSTRAINT "item_taxes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "item_taxes" ADD CONSTRAINT "item_taxes_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "item_taxes" ADD CONSTRAINT "item_taxes_template_fk" FOREIGN KEY ("tenant_id","item_tax_template_id") REFERENCES "public"."item_tax_templates"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "item_taxes_item_id_fk_idx" ON "item_taxes" USING btree ("tenant_id","item_id");
--> statement-breakpoint
CREATE INDEX "item_taxes_item_tax_template_id_fk_idx" ON "item_taxes" USING btree ("tenant_id","item_tax_template_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "item_taxes_one_per_date" ON "item_taxes" USING btree ("item_id",coalesce("valid_from", '0001-01-01'::date));
--> statement-breakpoint
CREATE UNIQUE INDEX "item_taxes_line_no" ON "item_taxes" USING btree ("item_id","line_no");
--> statement-breakpoint
CREATE TRIGGER "item_taxes_line_no" BEFORE INSERT ON "item_taxes" FOR EACH ROW EXECUTE FUNCTION "next_line_no"('item_id');
--> statement-breakpoint
CREATE TRIGGER "item_taxes_updated_at" BEFORE UPDATE ON "item_taxes" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "item_taxes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "item_taxes" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "item_taxes" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint

-- The backfill. An item's rate: a taxes row of the template of that rate (made when the company has none, Taxable)
INSERT INTO "item_tax_templates" ("tenant_id", "title", "gst_rate", "gst_treatment")
  SELECT DISTINCT i.tenant_id, 'GST ' || rtrim(rtrim(i.gst_rate::text, '0'), '.') || '%', i.gst_rate, CASE WHEN i.gst_rate = 0 THEN 'Nil-Rated' ELSE 'Taxable' END FROM "items" i
  WHERE i.gst_rate IS NOT NULL AND i.gst_rate IN (0, 0.25, 3, 5, 12, 18, 28, 40)
    AND NOT EXISTS (SELECT 1 FROM "item_tax_templates" t WHERE t.tenant_id = i.tenant_id AND t.gst_rate = i.gst_rate AND NOT t.disabled)
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT "code", "name", "gst_rate" FROM "items" WHERE "gst_rate" IS NOT NULL AND "gst_rate" NOT IN (0, 0.25, 3, 5, 12, 18, 28, 40) ORDER BY "code" LOOP
    RAISE NOTICE '0209 item % (%): GST % is not a rate slab: no taxes row (the setting)', r.code, r.name, r.gst_rate;
  END LOOP;
END $$;
--> statement-breakpoint
INSERT INTO "item_taxes" ("tenant_id", "item_id", "item_tax_template_id")
  SELECT i.tenant_id, i.id, (SELECT t.id FROM "item_tax_templates" t WHERE t.tenant_id = i.tenant_id AND t.gst_rate = i.gst_rate AND NOT t.disabled
    ORDER BY (t.gst_treatment = CASE WHEN i.gst_rate = 0 THEN 'Nil-Rated' ELSE 'Taxable' END) DESC, t.title LIMIT 1)
  FROM "items" i WHERE i.gst_rate IS NOT NULL AND i.gst_rate IN (0, 0.25, 3, 5, 12, 18, 28, 40);
--> statement-breakpoint
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT i.code, i.name, t.title FROM "item_taxes" x JOIN "items" i ON i.id = x.item_id JOIN "item_tax_templates" t ON t.id = x.item_tax_template_id ORDER BY i.code LOOP
    RAISE NOTICE '0209 item % (%): taxes %', r.code, r.name, r.title;
  END LOOP;
END $$;
--> statement-breakpoint
ALTER TABLE "items" DROP COLUMN "gst_rate";
--> statement-breakpoint
-- A code typed with dots or spaces: its digits, when they make a code; any other taken off
UPDATE "items" SET "hsn_code" = regexp_replace("hsn_code", '\D', '', 'g')
  WHERE "hsn_code" IS NOT NULL AND "hsn_code" !~ '^\d{4}(\d{2}(\d{2})?)?$' AND regexp_replace("hsn_code", '\D', '', 'g') ~ '^\d{4}(\d{2}(\d{2})?)?$';
--> statement-breakpoint
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT "code", "name", "hsn_code" FROM "items" WHERE "hsn_code" IS NOT NULL AND "hsn_code" !~ '^\d{4}(\d{2}(\d{2})?)?$' ORDER BY "code" LOOP
    RAISE NOTICE '0209 item % (%): HSN "%" is not 4, 6 or 8 digits: taken off', r.code, r.name, r.hsn_code;
  END LOOP;
END $$;
--> statement-breakpoint
UPDATE "items" SET "hsn_code" = NULL WHERE "hsn_code" IS NOT NULL AND "hsn_code" !~ '^\d{4}(\d{2}(\d{2})?)?$';
--> statement-breakpoint
-- Every code the items have, and the finished goods HSN the setting names (a product's item is made with it)
INSERT INTO "hsn_codes" ("tenant_id", "hsn_code")
  SELECT DISTINCT x.tenant_id, x.code FROM (
    SELECT "tenant_id", "hsn_code" AS code FROM "items" WHERE "hsn_code" IS NOT NULL
    UNION ALL
    SELECT s.tenant_id, s."value" #>> '{}' FROM "settings" s
      WHERE s."key" = 'masters.finished_goods_hsn' AND jsonb_typeof(s."value") = 'string' AND (s."value" #>> '{}') ~ '^\d{4}(\d{2}(\d{2})?)?$'
  ) x
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_hsn_fk" FOREIGN KEY ("tenant_id","hsn_code") REFERENCES "public"."hsn_codes"("tenant_id","hsn_code") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "items_hsn_code_fk_idx" ON "items" USING btree ("tenant_id","hsn_code");
--> statement-breakpoint
-- An item written with an HSN the master lacks (the data move, a script): the code is added to the master
CREATE FUNCTION "items_hsn_row"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."hsn_code" IS NOT NULL AND NEW."hsn_code" ~ '^\d{4}(\d{2}(\d{2})?)?$' THEN
    INSERT INTO "public"."hsn_codes" ("tenant_id", "hsn_code") VALUES (NEW."tenant_id", NEW."hsn_code") ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "items_hsn_row" BEFORE INSERT OR UPDATE OF "hsn_code" ON "items" FOR EACH ROW EXECUTE FUNCTION "items_hsn_row"();
--> statement-breakpoint
UPDATE "roles" r SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest(r."permissions" || ARRAY(
    SELECT w || substr(x, length('item_') + 1) FROM unnest(r."permissions") AS x CROSS JOIN (VALUES ('itemTaxTemplate_'), ('hsn_')) AS v(w)
    WHERE x in ('item_read', 'item_create', 'item_update')
  )) AS p
), "updated_at" = now()
WHERE r."permissions" && ARRAY['item_read', 'item_create', 'item_update']::text[];
