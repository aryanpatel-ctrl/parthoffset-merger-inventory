-- Price List and Item Price (ERPNext: Price List, Item Price; report 2026-12-01, owner question 4). No accounting:
-- the rate a line starts with.
--   price_lists: price_list_name once per company, currency, selling and / or buying, enabled (never deleted). Every
--     company starts with Standard Selling and Standard Buying (and by a trigger each new one)
--   item_prices: a rate on a price list (price_list_rate) for a product (selling: our sold item is the product) or an
--     item (buying), exactly one of them; for one customer (selling) or one supplier (buying), or for anyone; in a unit
--     (uom); valid from a date to a date or open. Its list's selling / buying are kept on it (as ERPNext copies them)
--     by a key that follows the list, so the database checks a product price is on a selling list, an item price on a
--     buying list, a customer only on selling and a supplier only on buying. Two prices of one list, product or item,
--     party and unit are never valid on one day (a trigger; the app says it first in words)
--   No quantity slabs: ERPNext's Item Price has no minimum quantity (slabs are its Pricing Rules) and no line here asks
--     for one, so none is kept
--   clients.default_price_list_id (a selling list), suppliers.default_price_list_id (a buying list): ERPNext's
--     Customer / Supplier default_price_list. A Customer PO line takes its rate as get_price_list_rate finds it
--     (modules/masters/item-prices.service); none: as before
--   Rights priceList_* and itemPrice_* (read: with product_read or item_read; create, update: with product_update or
--     item_update, as a product's rate and an item's were set)

CREATE TABLE "price_lists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"price_list_name" text NOT NULL,
	"currency" text DEFAULT 'INR' NOT NULL,
	"selling" boolean DEFAULT false NOT NULL,
	"buying" boolean DEFAULT false NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "price_lists_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "price_lists_tenant_id_kind" UNIQUE("tenant_id","id","selling","buying"),
	CONSTRAINT "price_lists_name" CHECK ("price_lists"."price_list_name" = btrim("price_lists"."price_list_name") and length("price_lists"."price_list_name") between 1 and 140),
	CONSTRAINT "price_lists_currency" CHECK ("price_lists"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "price_lists_kind" CHECK ("price_lists"."selling" or "price_lists"."buying")
);
--> statement-breakpoint
ALTER TABLE "price_lists" ADD CONSTRAINT "price_lists_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "price_lists_tenant_name" ON "price_lists" USING btree ("tenant_id",lower("price_list_name"));
--> statement-breakpoint
CREATE TRIGGER "price_lists_updated_at" BEFORE UPDATE ON "price_lists" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "price_lists" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "price_lists" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "price_lists" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE FUNCTION "starting_price_lists"(tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO "public"."price_lists" ("tenant_id", "price_list_name", "selling", "buying")
    VALUES (tenant, 'Standard Selling', true, false), (tenant, 'Standard Buying', false, true)
  ON CONFLICT DO NOTHING
$$;
--> statement-breakpoint
SELECT starting_price_lists(t.id) FROM "tenants" t;
--> statement-breakpoint
CREATE FUNCTION "tenant_starting_price_lists"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  was text := current_setting('app.tenant_id', true);
BEGIN
  PERFORM set_config('app.tenant_id', NEW.id::text, true);
  PERFORM starting_price_lists(NEW.id);
  PERFORM set_config('app.tenant_id', coalesce(was, ''), true);
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "tenants_starting_price_lists" AFTER INSERT ON "tenants" FOR EACH ROW EXECUTE FUNCTION "tenant_starting_price_lists"();
--> statement-breakpoint
CREATE TABLE "item_prices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"price_list_id" uuid NOT NULL,
	"selling" boolean NOT NULL,
	"buying" boolean NOT NULL,
	"product_id" uuid,
	"item_id" uuid,
	"customer_id" uuid,
	"supplier_id" uuid,
	"uom" text NOT NULL,
	"price_list_rate" numeric(18, 4) NOT NULL,
	"valid_from" date DEFAULT CURRENT_DATE NOT NULL,
	"valid_upto" date,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_prices_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "item_prices_one_of" CHECK (num_nonnulls("item_prices"."product_id", "item_prices"."item_id") = 1),
	CONSTRAINT "item_prices_product_selling" CHECK ("item_prices"."product_id" is null or "item_prices"."selling"),
	CONSTRAINT "item_prices_item_buying" CHECK ("item_prices"."item_id" is null or "item_prices"."buying"),
	CONSTRAINT "item_prices_customer_selling" CHECK ("item_prices"."customer_id" is null or ("item_prices"."selling" and "item_prices"."product_id" is not null)),
	CONSTRAINT "item_prices_supplier_buying" CHECK ("item_prices"."supplier_id" is null or ("item_prices"."buying" and "item_prices"."item_id" is not null)),
	CONSTRAINT "item_prices_rate" CHECK ("item_prices"."price_list_rate" >= 0),
	CONSTRAINT "item_prices_dates" CHECK ("item_prices"."valid_upto" is null or "item_prices"."valid_upto" >= "item_prices"."valid_from"),
	CONSTRAINT "item_prices_note" CHECK ("item_prices"."note" is null or length("item_prices"."note") <= 500)
);
--> statement-breakpoint
ALTER TABLE "item_prices" ADD CONSTRAINT "item_prices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "item_prices" ADD CONSTRAINT "item_prices_price_list_fk" FOREIGN KEY ("tenant_id","price_list_id","selling","buying") REFERENCES "public"."price_lists"("tenant_id","id","selling","buying") ON DELETE no action ON UPDATE cascade;
--> statement-breakpoint
ALTER TABLE "item_prices" ADD CONSTRAINT "item_prices_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "item_prices" ADD CONSTRAINT "item_prices_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "item_prices" ADD CONSTRAINT "item_prices_customer_fk" FOREIGN KEY ("tenant_id","customer_id") REFERENCES "public"."clients"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "item_prices" ADD CONSTRAINT "item_prices_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "item_prices" ADD CONSTRAINT "item_prices_uom_fk" FOREIGN KEY ("tenant_id","uom") REFERENCES "public"."units"("tenant_id","code") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "item_prices_price_list_id_fk_idx" ON "item_prices" USING btree ("tenant_id","price_list_id","selling","buying");
--> statement-breakpoint
CREATE INDEX "item_prices_product_id_fk_idx" ON "item_prices" USING btree ("tenant_id","product_id","valid_from");
--> statement-breakpoint
CREATE INDEX "item_prices_item_id_fk_idx" ON "item_prices" USING btree ("tenant_id","item_id","valid_from");
--> statement-breakpoint
CREATE INDEX "item_prices_customer_id_fk_idx" ON "item_prices" USING btree ("tenant_id","customer_id");
--> statement-breakpoint
CREATE INDEX "item_prices_supplier_id_fk_idx" ON "item_prices" USING btree ("tenant_id","supplier_id");
--> statement-breakpoint
CREATE INDEX "item_prices_uom_fk_idx" ON "item_prices" USING btree ("tenant_id","uom");
--> statement-breakpoint
CREATE TRIGGER "item_prices_updated_at" BEFORE UPDATE ON "item_prices" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "item_prices" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "item_prices" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "item_prices" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- No two prices of one list, product or item, party and unit valid on one day. Two saved at once are checked one after
-- the other (a lock on the list and what it prices, for the transaction)
CREATE FUNCTION "item_prices_no_overlap"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  other record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('item_prices'), hashtext(NEW.price_list_id::text || coalesce(NEW.product_id, NEW.item_id)::text));
  SELECT o."valid_from", o."valid_upto" INTO other FROM "public"."item_prices" o
    WHERE o.tenant_id = NEW.tenant_id AND o.price_list_id = NEW.price_list_id AND o.id <> NEW.id
      AND o.product_id IS NOT DISTINCT FROM NEW.product_id AND o.item_id IS NOT DISTINCT FROM NEW.item_id
      AND o.customer_id IS NOT DISTINCT FROM NEW.customer_id AND o.supplier_id IS NOT DISTINCT FROM NEW.supplier_id AND o.uom = NEW.uom
      AND daterange(o."valid_from", o."valid_upto", '[]') && daterange(NEW."valid_from", NEW."valid_upto", '[]')
    LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'A price on this list for the same % and unit is already valid from % to %: end that one first, or change the dates',
      CASE WHEN NEW.customer_id IS NOT NULL THEN 'customer' WHEN NEW.supplier_id IS NOT NULL THEN 'supplier' ELSE 'party (anyone)' END, other.valid_from, coalesce(other.valid_upto::text, 'open')
      USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "item_prices_no_overlap" BEFORE INSERT OR UPDATE OF "price_list_id", "product_id", "item_id", "customer_id", "supplier_id", "uom", "valid_from", "valid_upto" ON "item_prices"
  FOR EACH ROW EXECUTE FUNCTION "item_prices_no_overlap"();
--> statement-breakpoint
-- A party's default price list: a selling one for a customer, a buying one for a supplier
ALTER TABLE "clients" ADD COLUMN "default_price_list_id" uuid;
--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "default_price_list_id" uuid;
--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_default_price_list_fk" FOREIGN KEY ("tenant_id","default_price_list_id") REFERENCES "public"."price_lists"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_default_price_list_fk" FOREIGN KEY ("tenant_id","default_price_list_id") REFERENCES "public"."price_lists"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "clients_default_price_list_id_fk_idx" ON "clients" USING btree ("tenant_id","default_price_list_id");
--> statement-breakpoint
CREATE INDEX "suppliers_default_price_list_id_fk_idx" ON "suppliers" USING btree ("tenant_id","default_price_list_id");
--> statement-breakpoint
CREATE FUNCTION "party_price_list_kind"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  l record;
BEGIN
  IF NEW."default_price_list_id" IS NULL THEN RETURN NEW; END IF;
  SELECT p."price_list_name", p."selling", p."buying" INTO l FROM "public"."price_lists" p WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW."default_price_list_id";
  IF TG_ARGV[0] = 'selling' AND NOT l.selling THEN
    RAISE EXCEPTION 'Price list % is not a selling list: a customer''s default price list sells', l.price_list_name USING ERRCODE = 'check_violation';
  END IF;
  IF TG_ARGV[0] = 'buying' AND NOT l.buying THEN
    RAISE EXCEPTION 'Price list % is not a buying list: a supplier''s default price list buys', l.price_list_name USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "clients_price_list_kind" BEFORE INSERT OR UPDATE OF "default_price_list_id" ON "clients" FOR EACH ROW EXECUTE FUNCTION "party_price_list_kind"('selling');
--> statement-breakpoint
CREATE TRIGGER "suppliers_price_list_kind" BEFORE INSERT OR UPDATE OF "default_price_list_id" ON "suppliers" FOR EACH ROW EXECUTE FUNCTION "party_price_list_kind"('buying');
--> statement-breakpoint
-- A list's kind changed under its parties or prices: refused while a party or price needs the kind it had (the prices'
-- copy follows by the key; its checks then refuse a product price left on a list that no longer sells)
CREATE FUNCTION "price_lists_kind_kept"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.selling AND NOT NEW.selling AND EXISTS (SELECT 1 FROM "public"."clients" c WHERE c.tenant_id = NEW.tenant_id AND c.default_price_list_id = NEW.id) THEN
    RAISE EXCEPTION 'Price list % is a customer''s default: it keeps selling', NEW.price_list_name USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.buying AND NOT NEW.buying AND EXISTS (SELECT 1 FROM "public"."suppliers" s WHERE s.tenant_id = NEW.tenant_id AND s.default_price_list_id = NEW.id) THEN
    RAISE EXCEPTION 'Price list % is a supplier''s default: it keeps buying', NEW.price_list_name USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "price_lists_kind_kept" BEFORE UPDATE OF "selling", "buying" ON "price_lists" FOR EACH ROW EXECUTE FUNCTION "price_lists_kind_kept"();
--> statement-breakpoint
UPDATE "roles" r SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest(r."permissions" || ARRAY(
    SELECT w || a FROM (VALUES ('priceList_'), ('itemPrice_')) AS v(w) CROSS JOIN (VALUES ('read'), ('create'), ('update')) AS x(a)
    WHERE (x.a = 'read' AND r."permissions" && ARRAY['product_read', 'item_read']::text[])
       OR (x.a <> 'read' AND r."permissions" && ARRAY['product_update', 'item_update']::text[])
  )) AS p
), "updated_at" = now()
WHERE r."permissions" && ARRAY['product_read', 'item_read', 'product_update', 'item_update']::text[];
