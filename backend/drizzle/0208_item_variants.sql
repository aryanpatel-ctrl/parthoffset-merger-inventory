-- Item variants (ERPNext: Item.has_variants, Item.variant_of and the child Item Variant Attribute; report 2026-12-01
-- item 8). A paper family is a template item; each paper is one of its variants:
--   items.has_variants: a template. It is never bought, stocked, issued or put on a line: every line and ledger table
--     refuses one (the trigger refuse_template_item), and the pickers and stock lists leave it out. An item with stock
--     can't become one; a template with variants stays one
--   items.variant_of: the template a variant is made from (a template is never a variant)
--   item_variant_attributes: an item's attribute rows (attribute, its value or numeric value). On a template a row with
--     a value fixes it for every variant (the family); a row with none is what the variants differ by. A variant has a
--     row, with a value, for each of its template's that fixes one (the same value) and may have one for each that
--     varies; never one its template lacks (checked at commit, the constraint trigger item_variant_check)
-- Why the template is quality × GSM × mill and the variants its sizes: that is how paper is bought and planned (one
-- board of one mill and weight, in the sheet sizes the jobs need: Review, RFQ and the reorder levels group by it), and
-- every paper becomes a variant with nothing lost: its quality, GSM and mill are its template's fixed rows, its size its
-- own Size row (a paper with no size: no Size row), its name, code, stock and documents stay its own.
-- The words (items.attributes quality, mill, gsm, widthIn, lengthIn) stay for the ~30 readers, equal to the rows
-- whoever writes: rows written → the words follow (item_variant_attributes_words); words written (the data move, a
-- script) → tidied to the attribute's value (made when there is none), the template found or made, the rows follow
-- (items_paper_variant before, items_variant_rows after). Backfill: one template per family, each paper its variant.

ALTER TABLE "items" ADD COLUMN "has_variants" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "variant_of" uuid;
--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_variant_of_fk" FOREIGN KEY ("tenant_id","variant_of") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "items_variant_of_fk_idx" ON "items" USING btree ("tenant_id","variant_of");
--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_template_not_variant" CHECK (not ("items"."has_variants" and "items"."variant_of" is not null));
--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_variants_bought_only" CHECK ("items"."item_type" <> 'finished' or (not "items"."has_variants" and "items"."variant_of" is null));
--> statement-breakpoint
CREATE TABLE "item_variant_attributes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"attribute_id" uuid NOT NULL,
	"attribute_value_id" uuid,
	"numeric_value" numeric(18, 3),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_variant_attributes_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "item_variant_attributes_line_no_positive" CHECK ("item_variant_attributes"."line_no" > 0),
	CONSTRAINT "item_variant_attributes_one_value" CHECK ("item_variant_attributes"."attribute_value_id" is null or "item_variant_attributes"."numeric_value" is null)
);
--> statement-breakpoint
ALTER TABLE "item_variant_attributes" ADD CONSTRAINT "item_variant_attributes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "item_variant_attributes" ADD CONSTRAINT "item_variant_attributes_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "item_variant_attributes" ADD CONSTRAINT "item_variant_attributes_attribute_fk" FOREIGN KEY ("tenant_id","attribute_id") REFERENCES "public"."item_attributes"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "item_variant_attributes" ADD CONSTRAINT "item_variant_attributes_value_fk" FOREIGN KEY ("tenant_id","attribute_id","attribute_value_id") REFERENCES "public"."item_attribute_values"("tenant_id","attribute_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "item_variant_attributes_item_id_fk_idx" ON "item_variant_attributes" USING btree ("tenant_id","item_id");
--> statement-breakpoint
CREATE INDEX "item_variant_attributes_attribute_id_fk_idx" ON "item_variant_attributes" USING btree ("tenant_id","attribute_id","attribute_value_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "item_variant_attributes_one" ON "item_variant_attributes" USING btree ("item_id","attribute_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "item_variant_attributes_line_no" ON "item_variant_attributes" USING btree ("item_id","line_no");
--> statement-breakpoint
CREATE TRIGGER "item_variant_attributes_line_no" BEFORE INSERT ON "item_variant_attributes" FOR EACH ROW EXECUTE FUNCTION "next_line_no"('item_id');
--> statement-breakpoint
CREATE TRIGGER "item_variant_attributes_updated_at" BEFORE UPDATE ON "item_variant_attributes" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "item_variant_attributes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "item_variant_attributes" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "item_variant_attributes" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- One active template per family (quality × GSM × mill, by the words' keys)
CREATE UNIQUE INDEX "items_paper_template_family" ON "items" USING btree ("tenant_id",attribute_value_key("attributes"->>'quality'),("attributes"->>'gsm'),coalesce(attribute_value_key("attributes"->>'mill'), ''))
  WHERE "items"."item_type" = 'paper' AND "items"."has_variants" AND "items"."status" = 1;
--> statement-breakpoint

-- A row's value: of its attribute's kind (numeric: in its range, on its increment, ERPNext validate_is_incremental)
CREATE FUNCTION "item_variant_attributes_value"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  a record;
BEGIN
  SELECT "attribute_name", "numeric_values", "from_range", "to_range", "increment" INTO a FROM "public"."item_attributes" WHERE tenant_id = NEW.tenant_id AND id = NEW.attribute_id;
  IF a.numeric_values AND NEW.attribute_value_id IS NOT NULL THEN
    RAISE EXCEPTION '% is a number: give it a value, not one of a list', a.attribute_name USING ERRCODE = 'check_violation';
  END IF;
  IF NOT a.numeric_values AND NEW.numeric_value IS NOT NULL THEN
    RAISE EXCEPTION '% takes one of its values, not a number', a.attribute_name USING ERRCODE = 'check_violation';
  END IF;
  IF a.numeric_values AND NEW.numeric_value IS NOT NULL AND (NEW.numeric_value < a.from_range OR NEW.numeric_value > a.to_range OR mod(NEW.numeric_value - a.from_range, a.increment) <> 0) THEN
    RAISE EXCEPTION '% % is not one of its values: from % to %, in steps of %', a.attribute_name, rtrim(rtrim(NEW.numeric_value::text, '0'), '.'),
      rtrim(rtrim(a.from_range::text, '0'), '.'), rtrim(rtrim(a.to_range::text, '0'), '.'), rtrim(rtrim(a.increment::text, '0'), '.') USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "item_variant_attributes_value" BEFORE INSERT OR UPDATE ON "item_variant_attributes" FOR EACH ROW EXECUTE FUNCTION "item_variant_attributes_value"();
--> statement-breakpoint

-- The attribute of a company that holds a paper detail (quality, mill, gsm, size)
CREATE FUNCTION "paper_attribute"(tenant uuid, field text) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT id FROM "public"."item_attributes" WHERE tenant_id = tenant AND paper_field = field
$$;
--> statement-breakpoint
-- A number without the zeros its column pads it with (300.000 → 300), as the words keep it
CREATE FUNCTION "plain_number"(numeric) RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN $1 IS NULL THEN NULL WHEN $1::text LIKE '%.%' THEN rtrim(rtrim($1::text, '0'), '.')::numeric ELSE $1 END
$$;
--> statement-breakpoint
-- The value a typed word means in the attribute holding this paper detail: its key's value, else a new one (null: the
-- word has no letters or digits; a quality of none is "Not given")
CREATE FUNCTION "attribute_value_for"(tenant uuid, field text, word text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  attr uuid := paper_attribute(tenant, field);
  typed text := CASE WHEN field = 'quality' AND attribute_value_key(word) IS NULL THEN 'Not given' ELSE attribute_value_name(word) END;
  found uuid;
BEGIN
  IF attr IS NULL OR attribute_value_key(typed) IS NULL THEN RETURN NULL; END IF;
  SELECT id INTO found FROM "public"."item_attribute_values" WHERE tenant_id = tenant AND attribute_id = attr AND value_key = attribute_value_key(typed);
  IF found IS NULL THEN
    INSERT INTO "public"."item_attribute_values" ("tenant_id", "attribute_id", "attribute_value", "abbr")
      VALUES (tenant, attr, typed, attribute_value_abbr(tenant, attr, CASE WHEN field = 'size' THEN replace(typed, ' in', '') ELSE typed END))
      ON CONFLICT DO NOTHING RETURNING id INTO found;
    IF found IS NULL THEN SELECT id INTO found FROM "public"."item_attribute_values" WHERE tenant_id = tenant AND attribute_id = attr AND value_key = attribute_value_key(typed); END IF;
  END IF;
  RETURN found;
END
$$;
--> statement-breakpoint
-- A value's words (volatile: it reads a value made earlier in the same statement)
CREATE FUNCTION "attribute_value_text"(id uuid) RETURNS text LANGUAGE sql VOLATILE AS $$
  SELECT "attribute_value" FROM "public"."item_attribute_values" v WHERE v.id = $1
$$;
--> statement-breakpoint
-- The next code of a kind of item (the counter Master › Number Series shows; TPL00001 for templates), never one taken
CREATE FUNCTION "next_item_code"(tenant uuid, code_kind text, prefix text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  n bigint;
  made text;
BEGIN
  LOOP
    INSERT INTO "public"."master_code_counters" ("tenant_id", "kind", "next_value") VALUES (tenant, code_kind, 2)
      ON CONFLICT ("tenant_id", "kind") DO UPDATE SET "next_value" = "master_code_counters"."next_value" + 1
      RETURNING "next_value" - 1 INTO n;
    made := prefix || lpad(n::text, 5, '0');
    EXIT WHEN NOT EXISTS (SELECT 1 FROM "public"."items" i WHERE i.tenant_id = tenant AND i.code = made);
  END LOOP;
  RETURN made;
END
$$;
--> statement-breakpoint
-- The template of a paper family (its tidy words): the active one, else an inactive one, else a new one made like the
-- paper it is for (its stock unit, HSN, paper type). Null: no family (a GSM that is not a whole number from 1 to 2000)
CREATE FUNCTION "paper_template_for"(tenant uuid, quality text, gsm text, mill text, stock_uom text, hsn text, paper_type uuid, made_by uuid) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  found uuid;
BEGIN
  IF attribute_value_key(quality) IS NULL OR gsm IS NULL OR gsm !~ '^\d{1,4}$' OR gsm::integer NOT BETWEEN 1 AND 2000 THEN RETURN NULL; END IF;
  SELECT id INTO found FROM "public"."items" t
    WHERE t.tenant_id = tenant AND t.item_type = 'paper' AND t.has_variants AND attribute_value_key(t.attributes->>'quality') = attribute_value_key(quality)
      AND t.attributes->>'gsm' = gsm AND coalesce(attribute_value_key(t.attributes->>'mill'), '') = coalesce(attribute_value_key(mill), '')
    ORDER BY t.status DESC, t.created_at LIMIT 1;
  IF found IS NOT NULL THEN RETURN found; END IF;
  INSERT INTO "public"."items" ("tenant_id", "code", "item_type", "name", "stock_uom", "hsn_code", "paper_type_id", "attributes", "has_variants", "created_by")
    VALUES (tenant, next_item_code(tenant, 'item.template', 'TPL'), 'paper', paper_display_name(quality, gsm, mill), coalesce(stock_uom, 'Sheets'), hsn, paper_type,
      jsonb_build_object('quality', quality, 'gsm', gsm::integer) || CASE WHEN attribute_value_key(mill) IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('mill', mill) END, true, made_by)
    RETURNING id INTO found;
  RETURN found;
END
$$;
--> statement-breakpoint
-- A paper's rows from its words: quality, GSM, mill (none: no row) and, on a variant, its size (none: no row); on a
-- template the size is the row its variants differ by (no value)
CREATE FUNCTION "paper_rows_from_words"(item uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  it record;
  g record;
  v uuid;
  size text;
BEGIN
  SELECT i.id, i.tenant_id, i.attributes, i.has_variants INTO it FROM "public"."items" i WHERE i.id = item AND i.item_type = 'paper';
  IF NOT FOUND THEN RETURN; END IF;
  v := attribute_value_for(it.tenant_id, 'quality', it.attributes->>'quality');
  INSERT INTO "public"."item_variant_attributes" ("tenant_id", "item_id", "attribute_id", "attribute_value_id") VALUES (it.tenant_id, it.id, paper_attribute(it.tenant_id, 'quality'), v)
    ON CONFLICT ("item_id", "attribute_id") DO UPDATE SET "attribute_value_id" = EXCLUDED."attribute_value_id", "numeric_value" = NULL
    WHERE "item_variant_attributes"."attribute_value_id" IS DISTINCT FROM EXCLUDED."attribute_value_id" OR "item_variant_attributes"."numeric_value" IS NOT NULL;
  SELECT a.from_range, a.to_range, a."increment" INTO g FROM "public"."item_attributes" a WHERE a.id = paper_attribute(it.tenant_id, 'gsm');
  IF (it.attributes->>'gsm') ~ '^\d{1,6}(\.\d{1,3})?$' AND (it.attributes->>'gsm')::numeric BETWEEN g.from_range AND g.to_range AND mod((it.attributes->>'gsm')::numeric - g.from_range, g."increment") = 0 THEN
    INSERT INTO "public"."item_variant_attributes" ("tenant_id", "item_id", "attribute_id", "numeric_value") VALUES (it.tenant_id, it.id, paper_attribute(it.tenant_id, 'gsm'), (it.attributes->>'gsm')::numeric)
      ON CONFLICT ("item_id", "attribute_id") DO UPDATE SET "numeric_value" = EXCLUDED."numeric_value", "attribute_value_id" = NULL
      WHERE "item_variant_attributes"."numeric_value" IS DISTINCT FROM EXCLUDED."numeric_value" OR "item_variant_attributes"."attribute_value_id" IS NOT NULL;
  ELSE
    DELETE FROM "public"."item_variant_attributes" WHERE item_id = it.id AND attribute_id = paper_attribute(it.tenant_id, 'gsm');
  END IF;
  v := attribute_value_for(it.tenant_id, 'mill', it.attributes->>'mill');
  IF v IS NULL THEN
    DELETE FROM "public"."item_variant_attributes" WHERE item_id = it.id AND attribute_id = paper_attribute(it.tenant_id, 'mill');
  ELSE
    INSERT INTO "public"."item_variant_attributes" ("tenant_id", "item_id", "attribute_id", "attribute_value_id") VALUES (it.tenant_id, it.id, paper_attribute(it.tenant_id, 'mill'), v)
      ON CONFLICT ("item_id", "attribute_id") DO UPDATE SET "attribute_value_id" = EXCLUDED."attribute_value_id" WHERE "item_variant_attributes"."attribute_value_id" IS DISTINCT FROM EXCLUDED."attribute_value_id";
  END IF;
  size := paper_size_value(it.attributes->>'widthIn', it.attributes->>'lengthIn');
  v := CASE WHEN it.has_variants OR size IS NULL THEN NULL ELSE attribute_value_for(it.tenant_id, 'size', size) END;
  IF it.has_variants OR v IS NOT NULL THEN
    INSERT INTO "public"."item_variant_attributes" ("tenant_id", "item_id", "attribute_id", "attribute_value_id") VALUES (it.tenant_id, it.id, paper_attribute(it.tenant_id, 'size'), v)
      ON CONFLICT ("item_id", "attribute_id") DO UPDATE SET "attribute_value_id" = EXCLUDED."attribute_value_id" WHERE "item_variant_attributes"."attribute_value_id" IS DISTINCT FROM EXCLUDED."attribute_value_id";
  ELSE
    DELETE FROM "public"."item_variant_attributes" WHERE item_id = it.id AND attribute_id = paper_attribute(it.tenant_id, 'size');
  END IF;
END
$$;
--> statement-breakpoint
-- A paper's words from its rows (the other way): quality, mill, GSM and, on a variant, widthIn × lengthIn; what has no
-- row is taken off (a size kept in another unit for the form, sizeUnit, stays)
CREATE FUNCTION "paper_words_from_rows"(item uuid) RETURNS jsonb LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  it record;
  words jsonb;
  r record;
BEGIN
  SELECT i.tenant_id, i.attributes, i.has_variants INTO it FROM "public"."items" i WHERE i.id = item AND i.item_type = 'paper';
  IF NOT FOUND THEN RETURN NULL; END IF;
  words := it.attributes - 'quality' - 'mill' - 'gsm' - 'widthIn' - 'lengthIn';
  FOR r IN SELECT a.paper_field, v.attribute_value, x.numeric_value FROM "public"."item_variant_attributes" x
      JOIN "public"."item_attributes" a ON a.id = x.attribute_id LEFT JOIN "public"."item_attribute_values" v ON v.id = x.attribute_value_id
      WHERE x.item_id = item AND a.paper_field IS NOT NULL LOOP
    IF r.paper_field IN ('quality', 'mill') AND r.attribute_value IS NOT NULL THEN words := words || jsonb_build_object(r.paper_field, r.attribute_value); END IF;
    IF r.paper_field = 'gsm' AND r.numeric_value IS NOT NULL THEN words := words || jsonb_build_object('gsm', plain_number(r.numeric_value)); END IF;
    IF r.paper_field = 'size' AND r.attribute_value IS NOT NULL AND paper_size_part(r.attribute_value, 1) IS NOT NULL THEN
      words := words || jsonb_build_object('widthIn', plain_number(paper_size_part(r.attribute_value, 1)), 'lengthIn', plain_number(paper_size_part(r.attribute_value, 2)));
    END IF;
  END LOOP;
  -- A size the rows can't say (no Size row on a template) stays as it was
  IF it.has_variants THEN words := words - 'widthIn' - 'lengthIn'; END IF;
  RETURN words;
END
$$;
--> statement-breakpoint
-- The words follow the rows: an item's words set from them when they differ (the guard app.attr_sync says which way a
-- change is going, so each side follows the other once)
CREATE FUNCTION "paper_words_follow"(item uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  words jsonb := paper_words_from_rows(item);
  was text := coalesce(current_setting('app.attr_sync', true), '');
BEGIN
  IF words IS NULL THEN RETURN; END IF;
  PERFORM set_config('app.attr_sync', 'rows', true);
  UPDATE "public"."items" SET "attributes" = words, "updated_at" = now() WHERE id = item AND "attributes" IS DISTINCT FROM words;
  PERFORM set_config('app.attr_sync', was, true);
END
$$;
--> statement-breakpoint

-- 1. The backfill. Every paper's words in its values' spelling (a quality of no letters or digits: "Not given"; a mill
-- of none: no mill), and its name too where it was made from them ("Art Card - 300 GSM - ITC …")
SELECT attribute_value_for(i.tenant_id, f.field, i."attributes"->>f.field) FROM "items" i CROSS JOIN (VALUES ('quality'), ('mill')) AS f(field) WHERE i."item_type" = 'paper';
--> statement-breakpoint
UPDATE "items" i SET
  "attributes" = CASE WHEN m.v IS NULL THEN x."attributes" - 'mill' ELSE jsonb_set(x."attributes", '{mill}', to_jsonb(m.v)) END || jsonb_build_object('quality', q.v),
  "name" = CASE
    WHEN left(x."name", length(paper_display_name(x."attributes"->>'quality', x."attributes"->>'gsm', x."attributes"->>'mill'))) = paper_display_name(x."attributes"->>'quality', x."attributes"->>'gsm', x."attributes"->>'mill')
      THEN paper_display_name(q.v, x."attributes"->>'gsm', m.v) || substr(x."name", length(paper_display_name(x."attributes"->>'quality', x."attributes"->>'gsm', x."attributes"->>'mill')) + 1)
    ELSE x."name" END
FROM "items" x
  CROSS JOIN LATERAL (SELECT attribute_value_text(attribute_value_for(x.tenant_id, 'quality', x."attributes"->>'quality')) AS v) q
  CROSS JOIN LATERAL (SELECT attribute_value_text(attribute_value_for(x.tenant_id, 'mill', x."attributes"->>'mill')) AS v) m
WHERE x.id = i.id AND x."item_type" = 'paper';
--> statement-breakpoint
-- One template per family, made like its oldest active paper; each paper its variant
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT i.id, i.tenant_id, i."attributes" AS a, i.stock_uom, i.hsn_code, i.paper_type_id, i.created_by FROM "items" i
      WHERE i."item_type" = 'paper' AND NOT i."has_variants" ORDER BY i."status" DESC, i."created_at", i."code" LOOP
    UPDATE "items" SET "variant_of" = paper_template_for(r.tenant_id, r.a->>'quality', r.a->>'gsm', r.a->>'mill', r.stock_uom, r.hsn_code, r.paper_type_id, r.created_by) WHERE id = r.id;
  END LOOP;
END $$;
--> statement-breakpoint
-- A template is active while one of its papers is
UPDATE "items" t SET "status" = CASE WHEN EXISTS (SELECT 1 FROM "items" v WHERE v.variant_of = t.id AND v.status = 1) THEN 1 ELSE 0 END
  WHERE t."has_variants";
--> statement-breakpoint
SELECT paper_rows_from_words(i.id) FROM "items" i WHERE i."item_type" = 'paper' ORDER BY i."has_variants" DESC;
--> statement-breakpoint
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT t.code, t.name, t.status, count(v.id) AS variants FROM "items" t LEFT JOIN "items" v ON v.variant_of = t.id WHERE t."has_variants" GROUP BY t.id ORDER BY t.name LOOP
    RAISE NOTICE '0208 template % "%" (%): % variants', r.code, r.name, CASE WHEN r.status = 1 THEN 'active' ELSE 'inactive' END, r.variants;
  END LOOP;
  FOR r IN SELECT i.code, i.name, i."attributes"->>'gsm' AS gsm FROM "items" i WHERE i."item_type" = 'paper' AND NOT i."has_variants" AND i.variant_of IS NULL LOOP
    RAISE NOTICE '0208 paper % "%": GSM "%" is not a whole number from 1 to 2000: no template', r.code, r.name, r.gsm;
  END LOOP;
END $$;
--> statement-breakpoint

-- 2. Words written: tidied to the values' spelling; the template followed (a link given: its words; words changed: the
-- template of the family they now say, made when there is none)
CREATE FUNCTION "items_paper_variant"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  t record;
  q text;
  m text;
BEGIN
  IF NEW."item_type" <> 'paper' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND NEW."attributes" IS NOT DISTINCT FROM OLD."attributes" AND NEW."variant_of" IS NOT DISTINCT FROM OLD."variant_of" AND NEW."has_variants" = OLD."has_variants" THEN RETURN NEW; END IF;
  IF NOT NEW."has_variants" AND NEW."variant_of" IS NOT NULL AND (TG_OP = 'INSERT' OR NEW."variant_of" IS DISTINCT FROM OLD."variant_of") THEN
    SELECT i."name", i."has_variants", i."attributes" INTO t FROM "public"."items" i WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW."variant_of";
    IF NOT coalesce(t.has_variants, false) THEN
      RAISE EXCEPTION '% is not a template: a variant is made from a template', coalesce(t.name, 'That item') USING ERRCODE = 'check_violation';
    END IF;
    NEW."attributes" := (NEW."attributes" - 'mill') || jsonb_build_object('quality', t.attributes->'quality', 'gsm', t.attributes->'gsm')
      || CASE WHEN t.attributes ? 'mill' THEN jsonb_build_object('mill', t.attributes->'mill') ELSE '{}'::jsonb END;
  END IF;
  q := attribute_value_text(attribute_value_for(NEW.tenant_id, 'quality', NEW."attributes"->>'quality'));
  m := attribute_value_text(attribute_value_for(NEW.tenant_id, 'mill', NEW."attributes"->>'mill'));
  IF q IS NOT NULL THEN NEW."attributes" := jsonb_set(NEW."attributes", '{quality}', to_jsonb(q)); END IF;
  NEW."attributes" := CASE WHEN m IS NULL THEN NEW."attributes" - 'mill' ELSE jsonb_set(NEW."attributes", '{mill}', to_jsonb(m)) END;
  IF NOT NEW."has_variants" THEN
    IF NEW."variant_of" IS NOT NULL THEN
      SELECT i."attributes" INTO t FROM "public"."items" i WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW."variant_of";
      IF attribute_value_key(t.attributes->>'quality') IS DISTINCT FROM attribute_value_key(q) OR (t.attributes->>'gsm') IS DISTINCT FROM (NEW."attributes"->>'gsm')
        OR coalesce(attribute_value_key(t.attributes->>'mill'), '') <> coalesce(attribute_value_key(m), '') THEN
        NEW."variant_of" := NULL;
      END IF;
    END IF;
    IF NEW."variant_of" IS NULL THEN
      NEW."variant_of" := paper_template_for(NEW.tenant_id, q, NEW."attributes"->>'gsm', m, NEW."stock_uom", NEW."hsn_code", NEW."paper_type_id", NEW."created_by");
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "items_paper_variant" BEFORE INSERT OR UPDATE ON "items" FOR EACH ROW EXECUTE FUNCTION "items_paper_variant"();
--> statement-breakpoint
-- The rows follow the words (not when the words have just followed the rows)
CREATE FUNCTION "items_variant_rows"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  was text := coalesce(current_setting('app.attr_sync', true), '');
BEGIN
  IF was = 'rows' THEN RETURN NULL; END IF;
  PERFORM set_config('app.attr_sync', 'words', true);
  PERFORM paper_rows_from_words(NEW.id);
  PERFORM set_config('app.attr_sync', was, true);
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "items_variant_rows" AFTER INSERT OR UPDATE OF "attributes", "variant_of", "has_variants" ON "items" FOR EACH ROW WHEN (NEW."item_type" = 'paper') EXECUTE FUNCTION "items_variant_rows"();
--> statement-breakpoint
-- The words follow the rows (not when the rows have just followed the words)
CREATE FUNCTION "item_variant_attributes_words"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(current_setting('app.attr_sync', true), '') = 'words' THEN RETURN NULL; END IF;
  PERFORM paper_words_follow(CASE WHEN TG_OP = 'DELETE' THEN OLD.item_id ELSE NEW.item_id END);
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "item_variant_attributes_words" AFTER INSERT OR UPDATE OR DELETE ON "item_variant_attributes" FOR EACH ROW EXECUTE FUNCTION "item_variant_attributes_words"();
--> statement-breakpoint
-- A value renamed: the words of every item that has it follow
CREATE FUNCTION "item_attribute_values_renamed"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r record;
BEGIN
  -- Templates first: a variant then still finds its template by the words they now share
  FOR r IN SELECT x.item_id FROM "public"."item_variant_attributes" x JOIN "public"."items" i ON i.id = x.item_id
      WHERE x.tenant_id = NEW.tenant_id AND x.attribute_value_id = NEW.id ORDER BY i."has_variants" DESC LOOP
    PERFORM paper_words_follow(r.item_id);
  END LOOP;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "item_attribute_values_renamed" AFTER UPDATE OF "attribute_value" ON "item_attribute_values" FOR EACH ROW WHEN (OLD."attribute_value" IS DISTINCT FROM NEW."attribute_value") EXECUTE FUNCTION "item_attribute_values_renamed"();
--> statement-breakpoint

-- 3. A variant agrees with its template (at commit, when every row of the change is written): a value for each attribute
-- the template fixes, the same one; a value for each row it has; no attribute the template lacks. A template stays one
-- while it has variants; an item with stock never becomes one
CREATE FUNCTION "item_variant_check_one"(item uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  it record;
  bad record;
BEGIN
  SELECT i.id, i.name, i.variant_of, i.has_variants INTO it FROM "public"."items" i WHERE i.id = item;
  IF NOT FOUND THEN RETURN; END IF;
  IF it.has_variants THEN
    FOR bad IN SELECT v.id FROM "public"."items" v WHERE v.variant_of = it.id LOOP
      PERFORM item_variant_check_one(bad.id);
    END LOOP;
    RETURN;
  END IF;
  IF it.variant_of IS NULL THEN RETURN; END IF;
  SELECT a.attribute_name, coalesce(tv.attribute_value, rtrim(rtrim(t.numeric_value::text, '0'), '.')) AS fixed, coalesce(vv.attribute_value, rtrim(rtrim(x.numeric_value::text, '0'), '.')) AS own
    INTO bad FROM "public"."item_variant_attributes" t
    JOIN "public"."item_attributes" a ON a.id = t.attribute_id
    LEFT JOIN "public"."item_attribute_values" tv ON tv.id = t.attribute_value_id
    LEFT JOIN "public"."item_variant_attributes" x ON x.item_id = it.id AND x.attribute_id = t.attribute_id
    LEFT JOIN "public"."item_attribute_values" vv ON vv.id = x.attribute_value_id
    WHERE t.item_id = it.variant_of AND (t.attribute_value_id IS NOT NULL OR t.numeric_value IS NOT NULL)
      AND (x.id IS NULL OR x.attribute_value_id IS DISTINCT FROM t.attribute_value_id OR x.numeric_value IS DISTINCT FROM t.numeric_value)
    LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION '%: its % is %, its template''s is %: a variant has its template''s %', it.name, bad.attribute_name, coalesce(bad.own, 'not given'), bad.fixed, bad.attribute_name
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT a.attribute_name INTO bad FROM "public"."item_variant_attributes" x JOIN "public"."item_attributes" a ON a.id = x.attribute_id
    WHERE x.item_id = it.id AND NOT EXISTS (SELECT 1 FROM "public"."item_variant_attributes" t WHERE t.item_id = it.variant_of AND t.attribute_id = x.attribute_id) LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION '%: its template has no attribute %', it.name, bad.attribute_name USING ERRCODE = 'check_violation';
  END IF;
  SELECT a.attribute_name INTO bad FROM "public"."item_variant_attributes" x JOIN "public"."item_attributes" a ON a.id = x.attribute_id
    WHERE x.item_id = it.id AND x.attribute_value_id IS NULL AND x.numeric_value IS NULL LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION '%: a variant gives its % a value', it.name, bad.attribute_name USING ERRCODE = 'check_violation';
  END IF;
END
$$;
--> statement-breakpoint
CREATE FUNCTION "item_variant_check"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  n text;
BEGIN
  IF TG_TABLE_NAME = 'items' THEN
    IF NOT NEW."has_variants" AND NEW."variant_of" IS NULL AND (TG_OP = 'INSERT' OR NOT OLD."has_variants") THEN RETURN NULL; END IF;
    IF TG_OP = 'UPDATE' AND OLD."has_variants" AND NOT NEW."has_variants" AND EXISTS (SELECT 1 FROM "public"."items" v WHERE v.tenant_id = NEW.tenant_id AND v.variant_of = NEW.id) THEN
      RAISE EXCEPTION '% has variants: it stays a template', NEW."name" USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."has_variants" AND (TG_OP = 'INSERT' OR NOT OLD."has_variants") AND EXISTS (SELECT 1 FROM "public"."stock_movements" s WHERE s.tenant_id = NEW.tenant_id AND s.item_id = NEW.id) THEN
      RAISE EXCEPTION '% has stock: it can''t be a template (make a new template and this item its variant)', NEW."name" USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."variant_of" IS NOT NULL THEN
      SELECT i."name" INTO n FROM "public"."items" i WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW."variant_of" AND NOT i."has_variants";
      IF FOUND THEN RAISE EXCEPTION '% is not a template: a variant is made from a template', n USING ERRCODE = 'check_violation'; END IF;
    END IF;
    PERFORM item_variant_check_one(NEW.id);
  ELSE
    PERFORM item_variant_check_one(CASE WHEN TG_OP = 'DELETE' THEN OLD.item_id ELSE NEW.item_id END);
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "items_variant_check" AFTER INSERT OR UPDATE OF "variant_of", "has_variants" ON "items" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "item_variant_check"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "item_variant_attributes_check" AFTER INSERT OR UPDATE OR DELETE ON "item_variant_attributes" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "item_variant_check"();
--> statement-breakpoint

-- 4. A template is never on a line or in the ledger (ERPNext: a template can't be transacted)
CREATE FUNCTION "refuse_template_item"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  given uuid := (to_jsonb(NEW)->>TG_ARGV[0])::uuid;
  n text;
BEGIN
  IF given IS NULL THEN RETURN NEW; END IF;
  SELECT i."name" INTO n FROM "public"."items" i WHERE i.id = given AND i."has_variants";
  IF FOUND THEN
    RAISE EXCEPTION '% is a template: choose one of its variants (a template is never bought, stocked, issued or put on a line)', n USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
DO $$
DECLARE
  t record;
BEGIN
  FOR t IN SELECT * FROM (VALUES
    ('stock_movements', 'item_id'), ('stock_batches', 'item_id'), ('po_lines', 'item_id'), ('mr_lines', 'item_id'), ('rfq_lines', 'item_id'), ('grn_lines', 'item_id'),
    ('material_issue_lines', 'item_id'), ('stock_adjustment_lines', 'item_id'), ('stock_transfer_lines', 'item_id'), ('stock_count_lines', 'item_id'),
    ('debit_note_lines', 'item_id'), ('purchase_return_lines', 'item_id'), ('job_card_materials', 'item_id'), ('job_material_demand_lines', 'item_id'),
    ('job_work_challan_lines', 'item_id'), ('mrp_proposals', 'item_id'), ('operation_card_row_materials', 'item_id'), ('scrap_sale_lines', 'item_id'),
    ('material_planning_policies', 'item_id'), ('job_cards', 'paper_item_id'), ('job_sheets', 'paper_item_id')
  ) AS x(tbl, col) WHERE to_regclass('public.' || x.tbl) IS NOT NULL LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT OR UPDATE OF %I ON %I FOR EACH ROW EXECUTE FUNCTION refuse_template_item(%L)', t.tbl || '_not_template', t.col, t.tbl, t.col);
  END LOOP;
END $$;
