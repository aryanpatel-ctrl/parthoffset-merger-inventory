-- Item Attribute (ERPNext: Item Attribute with its child Item Attribute Value; report 2026-12-01 item 8). A paper's
-- quality and mill were typed text in items.attributes (dev: 30 spellings of quality, 23 of mill over 434 papers). Now
-- they are the values of an Item Attribute, as ERPNext keeps a variant's attributes:
--   item_attributes: attribute_name once per company (any case), numeric_values with from_range / to_range / increment
--     (ERPNext's numeric attribute: GSM), disabled (an attribute is disabled, never deleted). paper_field: the paper
--     detail an attribute holds in items.attributes (quality, mill, gsm, size), so the ~30 readers of those words keep
--     reading them (0208's triggers keep them equal); a built-in attribute may be renamed, not disabled
--   item_attribute_values: its values (attribute_value, abbr, line_no). A value is once per attribute however it is
--     cased, spaced or punctuated (value_key: letters, digits and decimal points, lower case: 'Sinar  Mas', 'SINAR MAS'
--     and 'Sinar-Mas.' are one; '23.5 x 18 in' keeps its point); abbr once per attribute (any case)
--   Seeded for every company (and by a trigger for each new one): Paper Quality, Paper Mill, GSM (numeric 1 to 2000 by
--   1) and Size (a sheet size "23 x 36 in": discrete, the sizes papers come in). The values: the distinct texts of the
--   papers by their key, each named by the spelling most papers used ("Not given" for a quality of no letters or
--   digits); the sizes from widthIn × lengthIn. The mapping is raised as NOTICEs (spelling → value)
--   Rights itemAttribute_read, _create, _update to every role that holds the item master's (item_read, _create, _update)

-- The key a value is once by, and the tidy spelling of a typed one
CREATE FUNCTION "attribute_value_key"(text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT nullif(regexp_replace(lower(coalesce($1, '')), '[^[:alnum:].]+|\.(?![0-9])|(?<![0-9])\.', '', 'g'), '')
$$;
--> statement-breakpoint
CREATE FUNCTION "attribute_value_name"(text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT nullif(left(btrim(regexp_replace(coalesce($1, ''), '\s+', ' ', 'g')), 140), '')
$$;
--> statement-breakpoint
-- A sheet size as the Size attribute names it: "23 x 36 in" (inches as the paper keeps them, jsonb's own spelling)
CREATE FUNCTION "paper_size_value"(width text, length text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN width ~ '^\d+(\.\d+)?$' AND length ~ '^\d+(\.\d+)?$' AND width::numeric > 0 AND length::numeric > 0
    THEN regexp_replace(regexp_replace(width, '(\.\d*?)0+$', '\1'), '\.$', '') || ' x ' || regexp_replace(regexp_replace(length, '(\.\d*?)0+$', '\1'), '\.$', '') || ' in' END
$$;
--> statement-breakpoint
-- Its width and length back (the Size value's figures, inches)
CREATE FUNCTION "paper_size_part"(size text, part integer) RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT (regexp_match(size, '^(\d+(?:\.\d+)?) x (\d+(?:\.\d+)?) in$'))[part]::numeric
$$;
--> statement-breakpoint
-- A paper's name as the platform makes it from its words ("Art Card - 300 GSM - ITC"; domain/item-types paperName)
CREATE FUNCTION "paper_display_name"(quality text, gsm text, mill text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT concat_ws(' - ', nullif(quality, ''), CASE WHEN nullif(gsm, '') IS NULL THEN NULL ELSE gsm || ' GSM' END, nullif(mill, ''))
$$;
--> statement-breakpoint
CREATE TABLE "item_attributes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"attribute_name" text NOT NULL,
	"numeric_values" boolean DEFAULT false NOT NULL,
	"from_range" numeric(18, 3),
	"to_range" numeric(18, 3),
	"increment" numeric(18, 3),
	"paper_field" text,
	"disabled" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_attributes_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "item_attributes_name" CHECK ("item_attributes"."attribute_name" = btrim("item_attributes"."attribute_name") and length("item_attributes"."attribute_name") between 1 and 100),
	CONSTRAINT "item_attributes_paper_field" CHECK ("item_attributes"."paper_field" is null or "item_attributes"."paper_field" in ('quality', 'mill', 'gsm', 'size')),
	CONSTRAINT "item_attributes_paper_field_kind" CHECK ("item_attributes"."paper_field" is null or ("item_attributes"."paper_field" = 'gsm') = "item_attributes"."numeric_values"),
	CONSTRAINT "item_attributes_builtin_enabled" CHECK ("item_attributes"."paper_field" is null or not "item_attributes"."disabled"),
	CONSTRAINT "item_attributes_range" CHECK (
		("item_attributes"."numeric_values" and "item_attributes"."from_range" is not null and "item_attributes"."to_range" is not null and "item_attributes"."increment" > 0 and "item_attributes"."to_range" >= "item_attributes"."from_range")
		or (not "item_attributes"."numeric_values" and "item_attributes"."from_range" is null and "item_attributes"."to_range" is null and "item_attributes"."increment" is null))
);
--> statement-breakpoint
ALTER TABLE "item_attributes" ADD CONSTRAINT "item_attributes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "item_attributes_tenant_name" ON "item_attributes" USING btree ("tenant_id",lower("attribute_name"));
--> statement-breakpoint
CREATE UNIQUE INDEX "item_attributes_tenant_paper_field" ON "item_attributes" USING btree ("tenant_id","paper_field") WHERE "item_attributes"."paper_field" is not null;
--> statement-breakpoint
CREATE TRIGGER "item_attributes_updated_at" BEFORE UPDATE ON "item_attributes" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "item_attributes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "item_attributes" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "item_attributes" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE TABLE "item_attribute_values" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"attribute_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"attribute_value" text NOT NULL,
	"value_key" text GENERATED ALWAYS AS (attribute_value_key("attribute_value")) STORED,
	"abbr" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_attribute_values_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "item_attribute_values_of_attribute" UNIQUE("tenant_id","attribute_id","id"),
	CONSTRAINT "item_attribute_values_line_no_positive" CHECK ("item_attribute_values"."line_no" > 0),
	CONSTRAINT "item_attribute_values_value" CHECK ("item_attribute_values"."value_key" is not null and "item_attribute_values"."attribute_value" = btrim("item_attribute_values"."attribute_value") and length("item_attribute_values"."attribute_value") <= 140),
	CONSTRAINT "item_attribute_values_abbr" CHECK ("item_attribute_values"."abbr" = btrim("item_attribute_values"."abbr") and length("item_attribute_values"."abbr") between 1 and 140)
);
--> statement-breakpoint
ALTER TABLE "item_attribute_values" ADD CONSTRAINT "item_attribute_values_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "item_attribute_values" ADD CONSTRAINT "item_attribute_values_attribute_fk" FOREIGN KEY ("tenant_id","attribute_id") REFERENCES "public"."item_attributes"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "item_attribute_values_key" ON "item_attribute_values" USING btree ("tenant_id","attribute_id","value_key");
--> statement-breakpoint
CREATE UNIQUE INDEX "item_attribute_values_abbr_once" ON "item_attribute_values" USING btree ("tenant_id","attribute_id",lower("abbr"));
--> statement-breakpoint
CREATE UNIQUE INDEX "item_attribute_values_line_no" ON "item_attribute_values" USING btree ("attribute_id","line_no");
--> statement-breakpoint
CREATE TRIGGER "item_attribute_values_line_no" BEFORE INSERT ON "item_attribute_values" FOR EACH ROW EXECUTE FUNCTION "next_line_no"('attribute_id');
--> statement-breakpoint
CREATE TRIGGER "item_attribute_values_updated_at" BEFORE UPDATE ON "item_attribute_values" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "item_attribute_values" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "item_attribute_values" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "item_attribute_values" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- A value's abbreviation when none is given (ERPNext asks for one): its key in capitals, made unique in its attribute
CREATE FUNCTION "attribute_value_abbr"(tenant uuid, attribute uuid, value text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  base text := upper(left(coalesce(attribute_value_key(value), 'V'), 30));
  tried text := base;
  n integer := 1;
BEGIN
  WHILE EXISTS (SELECT 1 FROM "public"."item_attribute_values" v WHERE v.tenant_id = tenant AND v.attribute_id = attribute AND lower(v.abbr) = lower(tried)) LOOP
    n := n + 1;
    tried := base || '-' || n;
  END LOOP;
  RETURN tried;
END
$$;
--> statement-breakpoint
-- The four attributes a company starts with
CREATE FUNCTION "starting_item_attributes"(tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO "public"."item_attributes" ("tenant_id", "attribute_name", "numeric_values", "from_range", "to_range", "increment", "paper_field")
    SELECT tenant, a.name, a.num, a.f, a.t, a.i, a.field FROM (VALUES
      ('Paper Quality', false, NULL::numeric, NULL::numeric, NULL::numeric, 'quality'),
      ('Paper Mill', false, NULL, NULL, NULL, 'mill'),
      ('GSM', true, 1, 2000, 1, 'gsm'),
      ('Size', false, NULL, NULL, NULL, 'size')
    ) AS a(name, num, f, t, i, field)
  ON CONFLICT DO NOTHING
$$;
--> statement-breakpoint
SELECT starting_item_attributes(t.id) FROM "tenants" t;
--> statement-breakpoint
CREATE FUNCTION "tenant_starting_item_attributes"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  was text := current_setting('app.tenant_id', true);
BEGIN
  PERFORM set_config('app.tenant_id', NEW.id::text, true);
  PERFORM starting_item_attributes(NEW.id);
  PERFORM set_config('app.tenant_id', coalesce(was, ''), true);
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "tenants_starting_item_attributes" AFTER INSERT ON "tenants" FOR EACH ROW EXECUTE FUNCTION "tenant_starting_item_attributes"();
--> statement-breakpoint
-- The values: one per key, named by the spelling most papers used (then the first in order)
INSERT INTO "item_attribute_values" ("tenant_id", "attribute_id", "attribute_value", "abbr")
  SELECT y.tenant_id, y.attribute_id, y.n, upper(y.k) FROM (
    SELECT DISTINCT ON (x.tenant_id, x.field, x.k) x.tenant_id, a.id AS attribute_id, x.n, x.k FROM (
      SELECT i."tenant_id", f.field, attribute_value_name(i."attributes"->>f.field) AS n, attribute_value_key(i."attributes"->>f.field) AS k, count(*) AS c
      FROM "items" i CROSS JOIN (VALUES ('quality'), ('mill')) AS f(field)
      WHERE i."item_type" = 'paper' AND attribute_value_key(i."attributes"->>f.field) IS NOT NULL GROUP BY 1, 2, 3, 4
    ) x JOIN "item_attributes" a ON a.tenant_id = x.tenant_id AND a.paper_field = x.field
    ORDER BY x.tenant_id, x.field, x.k, x.c DESC, x.n
  ) y ORDER BY y.tenant_id, y.attribute_id, lower(y.n)
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- A paper whose quality has no letter or digit ('-', empty): the quality "Not given" (a paper has a quality)
INSERT INTO "item_attribute_values" ("tenant_id", "attribute_id", "attribute_value", "abbr")
  SELECT DISTINCT a.tenant_id, a.id, 'Not given', attribute_value_abbr(a.tenant_id, a.id, 'Not given') FROM "items" i JOIN "item_attributes" a ON a.tenant_id = i.tenant_id AND a.paper_field = 'quality'
  WHERE i."item_type" = 'paper' AND attribute_value_key(i."attributes"->>'quality') IS NULL
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- The sizes papers come in
INSERT INTO "item_attribute_values" ("tenant_id", "attribute_id", "attribute_value", "abbr")
  SELECT y.tenant_id, y.attribute_id, y.v, upper(replace(replace(y.v, ' in', ''), ' ', '')) FROM (
    SELECT DISTINCT i."tenant_id", a.id AS attribute_id, paper_size_value(i."attributes"->>'widthIn', i."attributes"->>'lengthIn') AS v,
      paper_size_part(paper_size_value(i."attributes"->>'widthIn', i."attributes"->>'lengthIn'), 1) AS w, paper_size_part(paper_size_value(i."attributes"->>'widthIn', i."attributes"->>'lengthIn'), 2) AS l
    FROM "items" i JOIN "item_attributes" a ON a.tenant_id = i.tenant_id AND a.paper_field = 'size'
    WHERE i."item_type" = 'paper' AND paper_size_value(i."attributes"->>'widthIn', i."attributes"->>'lengthIn') IS NOT NULL
  ) y ORDER BY y.tenant_id, y.w, y.l
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- The mapping, for the record (spelling → value, the papers with it)
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT f.field, i."attributes"->>f.field AS spelling, v."attribute_value" AS value, count(*) AS papers FROM "items" i
      CROSS JOIN (VALUES ('quality'), ('mill')) AS f(field)
      JOIN "item_attributes" a ON a.tenant_id = i.tenant_id AND a.paper_field = f.field
      JOIN "item_attribute_values" v ON v.attribute_id = a.id AND v.value_key = coalesce(attribute_value_key(i."attributes"->>f.field), CASE WHEN f.field = 'quality' THEN attribute_value_key('Not given') END)
      WHERE i."item_type" = 'paper' GROUP BY 1, 2, 3
    ORDER BY 1, 3, 2
  LOOP
    RAISE NOTICE '0207 % "%" -> "%" (% papers)', r.field, r.spelling, r.value, r.papers;
  END LOOP;
END $$;
--> statement-breakpoint
-- Rights, as the item master's
UPDATE "roles" r SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest(r."permissions" || ARRAY(
    SELECT 'itemAttribute_' || substr(x, length('item_') + 1) FROM unnest(r."permissions") AS x WHERE x in ('item_read', 'item_create', 'item_update')
  )) AS p
), "updated_at" = now()
WHERE r."permissions" && ARRAY['item_read', 'item_create', 'item_update']::text[];
