-- Item Group tree (ERPNext: Item Group with its Item Group Defaults and taxes; report 2026-12-01 item 9): the company
-- classifies its items freely (Paper → Board → FBB → WFBB) beside item_type, which stays the behaviour key the code reads.
-- Product categories (Box, Label …) group what a client orders, not the items bought, so they stay as they are.
--   item_groups: item_group_name once per company (any case), parent_item_group_id, is_group. One top root per company,
--     "All Item Groups" (ERPNext's), of no item type; under it a group per item type ("Paper", "Ink & Chemical" …, made
--     for every company and by a trigger for each new one), and the company's own groups under those or beside them.
--     Every group but the root is of one item type, its parent's (the root's children choose theirs); a group goes only
--     under a group (is_group), never under itself or its own branch; a group with groups under it stays a group; the
--     root stays the root. hsn_code (india_compliance's gst_hsn_code on Item Group): a new item's default HSN. disabled:
--     never deleted (no new item or group goes in it)
--   item_group_defaults (ERPNext Item Default, one per company): default_warehouse_id (a store of the company: where its
--     items are received when their storage policy names none), default_supplier_id (a PO drafted from an MR asks it
--     when the items were never bought), default_price_list_id (the buying list its items' PO rates start from when
--     the supplier has none)
--   item_group_taxes: the group's taxes rows (ERPNext Item Group.taxes): an item with no taxes of its own takes the
--     nearest group's up the tree, before its HSN code's
--   items.item_group_id: each item's group, of its own item type (a key on the pair); written with none, its type's group
--     under the root (a trigger), so every item is in the tree
--   Rights itemGroup_read, _create, _update to every role that holds the item master's

CREATE TABLE "item_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"item_group_name" text NOT NULL,
	"parent_item_group_id" uuid,
	"is_group" boolean DEFAULT false NOT NULL,
	"item_type" text,
	"hsn_code" text,
	"disabled" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_groups_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "item_groups_tenant_id_type" UNIQUE("tenant_id","id","item_type"),
	CONSTRAINT "item_groups_item_type" CHECK ("item_groups"."item_type" is null or "item_groups"."item_type" in ('paper', 'ink', 'films', 'packing', 'other', 'finished')),
	CONSTRAINT "item_groups_root" CHECK (("item_groups"."parent_item_group_id" is null) = ("item_groups"."item_type" is null)),
	CONSTRAINT "item_groups_root_is_group" CHECK ("item_groups"."parent_item_group_id" is not null or ("item_groups"."is_group" and not "item_groups"."disabled")),
	CONSTRAINT "item_groups_not_own_parent" CHECK ("item_groups"."parent_item_group_id" is null or "item_groups"."parent_item_group_id" <> "item_groups"."id"),
	CONSTRAINT "item_groups_name" CHECK ("item_groups"."item_group_name" = btrim("item_groups"."item_group_name") and length("item_groups"."item_group_name") between 1 and 140)
);
--> statement-breakpoint
ALTER TABLE "item_groups" ADD CONSTRAINT "item_groups_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "item_groups" ADD CONSTRAINT "item_groups_parent_fk" FOREIGN KEY ("tenant_id","parent_item_group_id") REFERENCES "public"."item_groups"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "item_groups" ADD CONSTRAINT "item_groups_hsn_fk" FOREIGN KEY ("tenant_id","hsn_code") REFERENCES "public"."hsn_codes"("tenant_id","hsn_code") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "item_groups_one_root" ON "item_groups" USING btree ("tenant_id") WHERE "item_groups"."parent_item_group_id" is null;
--> statement-breakpoint
CREATE UNIQUE INDEX "item_groups_tenant_name" ON "item_groups" USING btree ("tenant_id",lower("item_group_name"));
--> statement-breakpoint
CREATE INDEX "item_groups_parent_item_group_id_fk_idx" ON "item_groups" USING btree ("tenant_id","parent_item_group_id");
--> statement-breakpoint
CREATE INDEX "item_groups_hsn_code_fk_idx" ON "item_groups" USING btree ("tenant_id","hsn_code");
--> statement-breakpoint
CREATE TRIGGER "item_groups_updated_at" BEFORE UPDATE ON "item_groups" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "item_groups" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "item_groups" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "item_groups" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- The tree's rules the keys can't say (ERPNext's NestedSet checks)
CREATE FUNCTION "item_groups_tree"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  at uuid := NEW."parent_item_group_id";
  hops integer := 0;
  parent record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD."parent_item_group_id" IS NULL AND NEW."parent_item_group_id" IS NOT NULL THEN RAISE EXCEPTION '% stays the root of the tree', OLD."item_group_name" USING ERRCODE = 'check_violation'; END IF;
    IF NEW."item_type" IS DISTINCT FROM OLD."item_type" AND (EXISTS (SELECT 1 FROM "public"."item_groups" c WHERE c.tenant_id = NEW.tenant_id AND c."parent_item_group_id" = NEW.id)
      OR EXISTS (SELECT 1 FROM "public"."items" i WHERE i.tenant_id = NEW.tenant_id AND i."item_group_id" = NEW.id)) THEN
      RAISE EXCEPTION 'Item group % has groups or items in it: its item type stays', NEW."item_group_name" USING ERRCODE = 'check_violation';
    END IF;
    IF OLD."is_group" AND NOT NEW."is_group" AND EXISTS (SELECT 1 FROM "public"."item_groups" c WHERE c.tenant_id = NEW.tenant_id AND c."parent_item_group_id" = NEW.id) THEN
      RAISE EXCEPTION 'Item group % has groups under it: it stays a group', NEW."item_group_name" USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW."parent_item_group_id" IS NOT NULL AND (TG_OP = 'INSERT' OR NEW."parent_item_group_id" IS DISTINCT FROM OLD."parent_item_group_id" OR NEW."item_type" IS DISTINCT FROM OLD."item_type") THEN
    SELECT g."item_group_name", g."is_group", g."item_type" INTO parent FROM "public"."item_groups" g WHERE g.tenant_id = NEW.tenant_id AND g.id = NEW."parent_item_group_id";
    IF parent.is_group IS NOT TRUE THEN RAISE EXCEPTION 'Item group % can''t go under % (not a group: tick its Is Group first)', NEW."item_group_name", parent.item_group_name USING ERRCODE = 'check_violation'; END IF;
    IF parent.item_type IS NOT NULL AND parent.item_type <> NEW."item_type" THEN
      RAISE EXCEPTION 'Item group % is of another item type than %, the group it goes under', NEW."item_group_name", parent.item_group_name USING ERRCODE = 'check_violation';
    END IF;
    WHILE at IS NOT NULL AND hops < 1000 LOOP
      IF at = NEW.id THEN RAISE EXCEPTION 'Item group % can''t go under itself or a group under it', NEW."item_group_name" USING ERRCODE = 'check_violation'; END IF;
      SELECT g."parent_item_group_id" INTO at FROM "public"."item_groups" g WHERE g.tenant_id = NEW.tenant_id AND g.id = at;
      hops := hops + 1;
    END LOOP;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "item_groups_tree" BEFORE INSERT OR UPDATE ON "item_groups" FOR EACH ROW EXECUTE FUNCTION "item_groups_tree"();
--> statement-breakpoint
CREATE TABLE "item_group_defaults" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"item_group_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"company_id" uuid NOT NULL,
	"default_warehouse_id" uuid,
	"default_supplier_id" uuid,
	"default_price_list_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_group_defaults_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "item_group_defaults_one_per_company" UNIQUE("item_group_id","company_id"),
	CONSTRAINT "item_group_defaults_line_no_positive" CHECK ("item_group_defaults"."line_no" > 0)
);
--> statement-breakpoint
ALTER TABLE "item_group_defaults" ADD CONSTRAINT "item_group_defaults_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "item_group_defaults" ADD CONSTRAINT "item_group_defaults_group_fk" FOREIGN KEY ("tenant_id","item_group_id") REFERENCES "public"."item_groups"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "item_group_defaults" ADD CONSTRAINT "item_group_defaults_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "item_group_defaults" ADD CONSTRAINT "item_group_defaults_warehouse_fk" FOREIGN KEY ("tenant_id","default_warehouse_id") REFERENCES "public"."storage_locations"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "item_group_defaults" ADD CONSTRAINT "item_group_defaults_supplier_fk" FOREIGN KEY ("tenant_id","default_supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "item_group_defaults" ADD CONSTRAINT "item_group_defaults_price_list_fk" FOREIGN KEY ("tenant_id","default_price_list_id") REFERENCES "public"."price_lists"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "item_group_defaults_item_group_id_fk_idx" ON "item_group_defaults" USING btree ("tenant_id","item_group_id");
--> statement-breakpoint
CREATE INDEX "item_group_defaults_company_id_fk_idx" ON "item_group_defaults" USING btree ("tenant_id","company_id");
--> statement-breakpoint
CREATE INDEX "item_group_defaults_default_warehouse_id_fk_idx" ON "item_group_defaults" USING btree ("tenant_id","default_warehouse_id");
--> statement-breakpoint
CREATE INDEX "item_group_defaults_default_supplier_id_fk_idx" ON "item_group_defaults" USING btree ("tenant_id","default_supplier_id");
--> statement-breakpoint
CREATE INDEX "item_group_defaults_default_price_list_id_fk_idx" ON "item_group_defaults" USING btree ("tenant_id","default_price_list_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "item_group_defaults_line_no" ON "item_group_defaults" USING btree ("item_group_id","line_no");
--> statement-breakpoint
CREATE TRIGGER "item_group_defaults_line_no" BEFORE INSERT ON "item_group_defaults" FOR EACH ROW EXECUTE FUNCTION "next_line_no"('item_group_id');
--> statement-breakpoint
CREATE TRIGGER "item_group_defaults_updated_at" BEFORE UPDATE ON "item_group_defaults" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "item_group_defaults" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "item_group_defaults" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "item_group_defaults" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- A default store is one of the company's (a plant of that company), and a default price list buys
CREATE FUNCTION "item_group_defaults_check"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  n text;
BEGIN
  IF NEW."default_warehouse_id" IS NOT NULL THEN
    SELECT l."name" INTO n FROM "public"."storage_locations" l JOIN "public"."plants" p ON p.id = l.plant_id
      WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW."default_warehouse_id" AND p.company_id <> NEW."company_id";
    IF FOUND THEN RAISE EXCEPTION 'Store % is another company''s: an item group''s default store is of its company', n USING ERRCODE = 'check_violation'; END IF;
  END IF;
  IF NEW."default_price_list_id" IS NOT NULL THEN
    SELECT p."price_list_name" INTO n FROM "public"."price_lists" p WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW."default_price_list_id" AND NOT p."buying";
    IF FOUND THEN RAISE EXCEPTION 'Price list % is not a buying list: an item group''s default price list buys its items', n USING ERRCODE = 'check_violation'; END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "item_group_defaults_check" BEFORE INSERT OR UPDATE ON "item_group_defaults" FOR EACH ROW EXECUTE FUNCTION "item_group_defaults_check"();
--> statement-breakpoint
CREATE TABLE "item_group_taxes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"item_group_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"item_tax_template_id" uuid NOT NULL,
	"valid_from" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_group_taxes_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "item_group_taxes_line_no_positive" CHECK ("item_group_taxes"."line_no" > 0)
);
--> statement-breakpoint
ALTER TABLE "item_group_taxes" ADD CONSTRAINT "item_group_taxes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "item_group_taxes" ADD CONSTRAINT "item_group_taxes_group_fk" FOREIGN KEY ("tenant_id","item_group_id") REFERENCES "public"."item_groups"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "item_group_taxes" ADD CONSTRAINT "item_group_taxes_template_fk" FOREIGN KEY ("tenant_id","item_tax_template_id") REFERENCES "public"."item_tax_templates"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "item_group_taxes_item_group_id_fk_idx" ON "item_group_taxes" USING btree ("tenant_id","item_group_id");
--> statement-breakpoint
CREATE INDEX "item_group_taxes_item_tax_template_id_fk_idx" ON "item_group_taxes" USING btree ("tenant_id","item_tax_template_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "item_group_taxes_one_per_date" ON "item_group_taxes" USING btree ("item_group_id",coalesce("valid_from", '0001-01-01'::date));
--> statement-breakpoint
CREATE UNIQUE INDEX "item_group_taxes_line_no" ON "item_group_taxes" USING btree ("item_group_id","line_no");
--> statement-breakpoint
CREATE TRIGGER "item_group_taxes_line_no" BEFORE INSERT ON "item_group_taxes" FOR EACH ROW EXECUTE FUNCTION "next_line_no"('item_group_id');
--> statement-breakpoint
CREATE TRIGGER "item_group_taxes_updated_at" BEFORE UPDATE ON "item_group_taxes" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "item_group_taxes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "item_group_taxes" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "item_group_taxes" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- Every company's tree: All Item Groups, and a group per item type under it
CREATE FUNCTION "starting_item_groups"(tenant uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  root uuid;
BEGIN
  SELECT id INTO root FROM "public"."item_groups" WHERE tenant_id = tenant AND "parent_item_group_id" IS NULL;
  IF root IS NULL THEN
    INSERT INTO "public"."item_groups" ("tenant_id", "item_group_name", "is_group") VALUES (tenant, 'All Item Groups', true) RETURNING id INTO root;
  END IF;
  INSERT INTO "public"."item_groups" ("tenant_id", "item_group_name", "parent_item_group_id", "item_type", "is_group")
    SELECT tenant, r.name, root, r.item_type, true FROM (VALUES ('Paper', 'paper'), ('Ink & Chemical', 'ink'), ('Films', 'films'), ('Packing Material', 'packing'), ('Other Materials', 'other'), ('Finished Goods', 'finished')) AS r(name, item_type)
    WHERE NOT EXISTS (SELECT 1 FROM "public"."item_groups" g WHERE g.tenant_id = tenant AND g."parent_item_group_id" = root AND g."item_type" = r.item_type)
    ON CONFLICT DO NOTHING;
END
$$;
--> statement-breakpoint
SELECT starting_item_groups(t.id) FROM "tenants" t;
--> statement-breakpoint
CREATE FUNCTION "tenant_starting_item_groups"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  was text := current_setting('app.tenant_id', true);
BEGIN
  PERFORM set_config('app.tenant_id', NEW.id::text, true);
  PERFORM starting_item_groups(NEW.id);
  PERFORM set_config('app.tenant_id', coalesce(was, ''), true);
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "tenants_starting_item_groups" AFTER INSERT ON "tenants" FOR EACH ROW EXECUTE FUNCTION "tenant_starting_item_groups"();
--> statement-breakpoint
-- An item type's group: the oldest group of that type right under the root
CREATE FUNCTION "item_type_group"(tenant uuid, type text) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT g.id FROM "public"."item_groups" g JOIN "public"."item_groups" r ON r.id = g."parent_item_group_id" AND r."parent_item_group_id" IS NULL
  WHERE g.tenant_id = tenant AND g."item_type" = type ORDER BY g."disabled", g."created_at", g.id LIMIT 1
$$;
--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "item_group_id" uuid;
--> statement-breakpoint
UPDATE "items" i SET "item_group_id" = item_type_group(i.tenant_id, i.item_type) WHERE i."item_group_id" IS NULL;
--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_item_group_fk" FOREIGN KEY ("tenant_id","item_group_id","item_type") REFERENCES "public"."item_groups"("tenant_id","id","item_type") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "items_item_group_id_fk_idx" ON "items" USING btree ("tenant_id","item_group_id","item_type");
--> statement-breakpoint
CREATE FUNCTION "items_default_group"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."item_group_id" IS NULL THEN NEW."item_group_id" := item_type_group(NEW.tenant_id, NEW."item_type"); END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "items_default_group" BEFORE INSERT OR UPDATE OF "item_group_id" ON "items" FOR EACH ROW EXECUTE FUNCTION "items_default_group"();
--> statement-breakpoint
UPDATE "roles" r SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest(r."permissions" || ARRAY(
    SELECT 'itemGroup_' || substr(x, length('item_') + 1) FROM unnest(r."permissions") AS x WHERE x in ('item_read', 'item_create', 'item_update')
  )) AS p
), "updated_at" = now()
WHERE r."permissions" && ARRAY['item_read', 'item_create', 'item_update']::text[];
