-- Address and Contact as ERPNext keeps them (report 2026-12-01 item 13; owner 2026-12-01: "the same as ERPNext"). A
-- supplier had one text address, one factory address and one contact; a client one contact, and its addresses in
-- client_addresses (each with a contact person). Now ERPNext's three tables:
--   1. addresses (ERPNext: Address): a title, its type (Billing, Shipping, Office, Plant, Warehouse, Other), address
--      lines, city, district, state, PIN code, country, GSTIN, phone, email, whether goods are delivered there
--      (is_shipping_address), status (disabled, never deleted: an order may deliver to it)
--   2. contacts (ERPNext: Contact): first and last name, designation, email, phone, mobile, what they are for
--      (purchase, accounts, dispatch, quality, general), the address they sit at (ERPNext: Contact.address), status
--   3. dynamic_links (ERPNext: Dynamic Link, the "Links" table of an Address or Contact): which supplier or client an
--      address or contact belongs to; one may belong to several. A party's primary address and primary contact are
--      marked on the link: one each per party (unique indexes), and only an active one (a trigger takes the mark off
--      an address or contact made inactive)
--   4. client_addresses is replaced: its rows become addresses with the same ids (an order's delivery address keeps
--      its link: orders_received.delivery_address_id now points to addresses), Office for the office and Plant
--      (delivered to) for the factories, in their order; each address's contact person a contact at that address
--      (dispatch for a factory's). The table is dropped: every reader reads the new tables (masters/address-views)
--   5. The single fields the old forms, the PO's supplier copy, PDFs and the data move use stay, as ERPNext's Supplier and
--      Customer keep their primary contact's and address's fields: suppliers.contact_* and clients.contact_* are the
--      primary contact's, suppliers.address and factory_address the first active office / plant address's. The database
--      keeps them equal both ways (the rows written give the fields; the fields written by someone give the rows: the
--      primary contact or the first address, made when there is none). A session flag (app.party_mirror) stops the echo
--   6. The backfill: each supplier's and client's single contact becomes its primary contact (for: general, so their
--      emails go where they went), a supplier's address its primary Office address and its factory address a Plant one

CREATE TABLE "addresses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"address_title" text,
	"address_type" text DEFAULT 'Billing' NOT NULL,
	"address_line1" text NOT NULL,
	"address_line2" text,
	"city" text,
	"district" text,
	"state" text,
	"pincode" text,
	"country" text DEFAULT 'India' NOT NULL,
	"gstin" text,
	"phone" text,
	"email_id" text,
	"is_shipping_address" boolean DEFAULT false NOT NULL,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "addresses_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "addresses_address_type" CHECK ("addresses"."address_type" in ('Billing', 'Shipping', 'Office', 'Plant', 'Warehouse', 'Other')),
	CONSTRAINT "addresses_line1" CHECK (btrim("addresses"."address_line1") <> ''),
	CONSTRAINT "addresses_status" CHECK ("addresses"."status" in (0, 1))
);
--> statement-breakpoint
ALTER TABLE "addresses" ADD CONSTRAINT "addresses_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE TRIGGER "addresses_updated_at" BEFORE UPDATE ON "addresses" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "addresses" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "addresses" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "addresses" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE TABLE "contacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"first_name" text NOT NULL,
	"last_name" text,
	"designation" text,
	"email_id" text,
	"phone" text,
	"mobile_no" text,
	"purposes" text[] DEFAULT '{general}'::text[] NOT NULL,
	"address_id" uuid,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contacts_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "contacts_first_name" CHECK (btrim("contacts"."first_name") <> '' and length("contacts"."first_name") <= 100),
	CONSTRAINT "contacts_purposes" CHECK (cardinality("contacts"."purposes") > 0 and "contacts"."purposes" <@ array['purchase', 'accounts', 'dispatch', 'quality', 'general']::text[]),
	CONSTRAINT "contacts_status" CHECK ("contacts"."status" in (0, 1))
);
--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_address_fk" FOREIGN KEY ("tenant_id","address_id") REFERENCES "public"."addresses"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "contacts_address_id_fk_idx" ON "contacts" USING btree ("tenant_id","address_id");
--> statement-breakpoint
CREATE TRIGGER "contacts_updated_at" BEFORE UPDATE ON "contacts" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "contacts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "contacts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "contacts" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE TABLE "dynamic_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"parent_type" text NOT NULL,
	"address_id" uuid,
	"contact_id" uuid,
	"link_doctype" text NOT NULL,
	"supplier_id" uuid,
	"client_id" uuid,
	"is_primary" boolean DEFAULT false NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dynamic_links_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "dynamic_links_parent_type" CHECK ("dynamic_links"."parent_type" in ('address', 'contact')),
	CONSTRAINT "dynamic_links_link_doctype" CHECK ("dynamic_links"."link_doctype" in ('supplier', 'client')),
	CONSTRAINT "dynamic_links_parent" CHECK (("dynamic_links"."parent_type" = 'address' and "dynamic_links"."address_id" is not null and "dynamic_links"."contact_id" is null)
		or ("dynamic_links"."parent_type" = 'contact' and "dynamic_links"."contact_id" is not null and "dynamic_links"."address_id" is null)),
	CONSTRAINT "dynamic_links_link" CHECK (("dynamic_links"."link_doctype" = 'supplier' and "dynamic_links"."supplier_id" is not null and "dynamic_links"."client_id" is null)
		or ("dynamic_links"."link_doctype" = 'client' and "dynamic_links"."client_id" is not null and "dynamic_links"."supplier_id" is null))
);
--> statement-breakpoint
ALTER TABLE "dynamic_links" ADD CONSTRAINT "dynamic_links_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dynamic_links" ADD CONSTRAINT "dynamic_links_address_fk" FOREIGN KEY ("tenant_id","address_id") REFERENCES "public"."addresses"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dynamic_links" ADD CONSTRAINT "dynamic_links_contact_fk" FOREIGN KEY ("tenant_id","contact_id") REFERENCES "public"."contacts"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dynamic_links" ADD CONSTRAINT "dynamic_links_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dynamic_links" ADD CONSTRAINT "dynamic_links_client_fk" FOREIGN KEY ("tenant_id","client_id") REFERENCES "public"."clients"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "dynamic_links_address_id_fk_idx" ON "dynamic_links" USING btree ("tenant_id","address_id");
--> statement-breakpoint
CREATE INDEX "dynamic_links_contact_id_fk_idx" ON "dynamic_links" USING btree ("tenant_id","contact_id");
--> statement-breakpoint
CREATE INDEX "dynamic_links_supplier_id_fk_idx" ON "dynamic_links" USING btree ("tenant_id","supplier_id");
--> statement-breakpoint
CREATE INDEX "dynamic_links_client_id_fk_idx" ON "dynamic_links" USING btree ("tenant_id","client_id");
--> statement-breakpoint
-- An address or contact belongs to a party once
CREATE UNIQUE INDEX "dynamic_links_once" ON "dynamic_links" USING btree ("tenant_id",coalesce("address_id", "contact_id"),coalesce("supplier_id", "client_id"));
--> statement-breakpoint
-- One primary address and one primary contact per party
CREATE UNIQUE INDEX "dynamic_links_one_primary" ON "dynamic_links" USING btree ("tenant_id","parent_type",coalesce("supplier_id", "client_id")) WHERE "is_primary";
--> statement-breakpoint
ALTER TABLE "dynamic_links" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "dynamic_links" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "dynamic_links" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- Only an active address or contact is a party's primary
CREATE FUNCTION "dynamic_links_primary_active"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st integer;
BEGIN
  IF NOT NEW.is_primary THEN RETURN NEW; END IF;
  IF NEW.parent_type = 'address' THEN SELECT status INTO st FROM "public"."addresses" WHERE id = NEW.address_id;
  ELSE SELECT status INTO st FROM "public"."contacts" WHERE id = NEW.contact_id; END IF;
  IF st IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'An inactive % can''t be a party''s primary one: make it active first', NEW.parent_type USING ERRCODE = 'check_violation', CONSTRAINT = 'dynamic_links_primary_active';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "dynamic_links_primary_active" BEFORE INSERT OR UPDATE OF "is_primary" ON "dynamic_links" FOR EACH ROW EXECUTE FUNCTION "dynamic_links_primary_active"();
--> statement-breakpoint

-- 4. client_addresses → addresses (same ids), their links (in their order; the office, else the first, primary) and
-- their contact persons
INSERT INTO "addresses" ("id", "tenant_id", "address_title", "address_type", "address_line1", "city", "district", "state", "pincode", "country", "is_shipping_address")
  SELECT id, tenant_id, name, CASE WHEN kind = 'office' THEN 'Office' ELSE 'Plant' END, btrim(address), city, district, state, pincode, country, kind = 'factory'
  FROM "client_addresses" WHERE btrim(address) <> '';
--> statement-breakpoint
INSERT INTO "dynamic_links" ("tenant_id", "parent_type", "address_id", "link_doctype", "client_id", "is_primary", "position")
  SELECT a.tenant_id, 'address', a.id, 'client', a.client_id,
    a.id = (SELECT x.id FROM "client_addresses" x WHERE x.client_id = a.client_id AND btrim(x.address) <> '' ORDER BY x.kind = 'office' DESC, x.position, x.id LIMIT 1), a.position
  FROM "client_addresses" a WHERE btrim(a.address) <> '';
--> statement-breakpoint
CREATE TEMP TABLE "_address_people" ON COMMIT DROP AS
  SELECT gen_random_uuid() AS contact_id, a.* FROM "client_addresses" a
  WHERE btrim(a.address) <> '' AND (coalesce(btrim(a.contact_name), '') <> '' OR coalesce(btrim(a.contact_phone), '') <> '' OR coalesce(btrim(a.contact_email), '') <> '');
--> statement-breakpoint
INSERT INTO "contacts" ("id", "tenant_id", "first_name", "mobile_no", "email_id", "purposes", "address_id")
  SELECT contact_id, tenant_id, left(coalesce(nullif(btrim(contact_name), ''), nullif(btrim(contact_email), ''), btrim(contact_phone)), 100), nullif(btrim(contact_phone), ''), nullif(btrim(contact_email), ''),
    CASE WHEN kind = 'office' THEN '{general}'::text[] ELSE '{dispatch}'::text[] END, id
  FROM "_address_people";
--> statement-breakpoint
INSERT INTO "dynamic_links" ("tenant_id", "parent_type", "contact_id", "link_doctype", "client_id", "position")
  SELECT tenant_id, 'contact', contact_id, 'client', client_id, 100 + position FROM "_address_people";
--> statement-breakpoint
ALTER TABLE "orders_received" DROP CONSTRAINT IF EXISTS "orders_received_delivery_address_fk";
--> statement-breakpoint
ALTER TABLE "orders_received" ADD CONSTRAINT "orders_received_delivery_address_fk" FOREIGN KEY ("tenant_id","delivery_address_id") REFERENCES "public"."addresses"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
DROP TABLE "client_addresses";
--> statement-breakpoint

-- 6. A party's single contact: its primary contact; a supplier's address and factory address: its Office (primary) and
-- Plant addresses
CREATE TEMP TABLE "_party_people" ON COMMIT DROP AS
  SELECT gen_random_uuid() AS contact_id, 'supplier'::text AS kind, id AS party_id, tenant_id, contact_name, contact_phone, contact_email, created_by, created_at FROM "suppliers"
    WHERE coalesce(btrim(contact_name), '') <> '' OR coalesce(btrim(contact_phone), '') <> '' OR coalesce(btrim(contact_email), '') <> ''
  UNION ALL
  SELECT gen_random_uuid(), 'client', id, tenant_id, contact_name, contact_phone, contact_email, created_by, created_at FROM "clients"
    WHERE coalesce(btrim(contact_name), '') <> '' OR coalesce(btrim(contact_phone), '') <> '' OR coalesce(btrim(contact_email), '') <> '';
--> statement-breakpoint
INSERT INTO "contacts" ("id", "tenant_id", "first_name", "mobile_no", "email_id", "purposes", "created_by", "created_at")
  SELECT contact_id, tenant_id, left(coalesce(nullif(btrim(contact_name), ''), nullif(btrim(contact_email), ''), btrim(contact_phone)), 100), nullif(btrim(contact_phone), ''), nullif(btrim(contact_email), ''),
    '{general}', created_by, created_at
  FROM "_party_people";
--> statement-breakpoint
INSERT INTO "dynamic_links" ("tenant_id", "parent_type", "contact_id", "link_doctype", "supplier_id", "client_id", "is_primary")
  SELECT tenant_id, 'contact', contact_id, kind, CASE WHEN kind = 'supplier' THEN party_id END, CASE WHEN kind = 'client' THEN party_id END, true FROM "_party_people";
--> statement-breakpoint
CREATE TEMP TABLE "_supplier_places" ON COMMIT DROP AS
  SELECT gen_random_uuid() AS address_id, 'Office'::text AS t, id AS supplier_id, tenant_id, btrim(address) AS line, country, state, city, pincode, created_by, created_at, 0 AS position
    FROM "suppliers" WHERE coalesce(btrim(address), '') <> ''
  UNION ALL
  SELECT gen_random_uuid(), 'Plant', id, tenant_id, btrim(factory_address), country, NULL, NULL, NULL, created_by, created_at, 1 FROM "suppliers" WHERE coalesce(btrim(factory_address), '') <> '';
--> statement-breakpoint
INSERT INTO "addresses" ("id", "tenant_id", "address_type", "address_line1", "country", "state", "city", "pincode", "is_shipping_address", "created_by", "created_at")
  SELECT address_id, tenant_id, t, line, coalesce(country, 'India'), state, city, pincode, false, created_by, created_at FROM "_supplier_places";
--> statement-breakpoint
INSERT INTO "dynamic_links" ("tenant_id", "parent_type", "address_id", "link_doctype", "supplier_id", "is_primary", "position")
  SELECT tenant_id, 'address', address_id, 'supplier', supplier_id, t = 'Office' OR NOT EXISTS (SELECT 1 FROM "_supplier_places" o WHERE o.supplier_id = p.supplier_id AND o.t = 'Office'), position
  FROM "_supplier_places" p;
--> statement-breakpoint
-- The fields as the rows give them (a name taken from the email or phone where none was typed; spaces trimmed)
UPDATE "suppliers" s SET "contact_name" = c.first_name, "contact_phone" = c.mobile_no, "contact_email" = c.email_id, "updated_at" = now()
  FROM "dynamic_links" l JOIN "contacts" c ON c.id = l.contact_id
  WHERE l.supplier_id = s.id AND l.is_primary AND l.parent_type = 'contact'
    AND (s."contact_name", s."contact_phone", s."contact_email") IS DISTINCT FROM (c.first_name, c.mobile_no, c.email_id);
--> statement-breakpoint
UPDATE "clients" s SET "contact_name" = c.first_name, "contact_phone" = c.mobile_no, "contact_email" = c.email_id, "updated_at" = now()
  FROM "dynamic_links" l JOIN "contacts" c ON c.id = l.contact_id
  WHERE l.client_id = s.id AND l.is_primary AND l.parent_type = 'contact'
    AND (s."contact_name", s."contact_phone", s."contact_email") IS DISTINCT FROM (c.first_name, c.mobile_no, c.email_id);
--> statement-breakpoint
UPDATE "suppliers" SET "address" = nullif(btrim("address"), ''), "factory_address" = nullif(btrim("factory_address"), ''), "updated_at" = now()
  WHERE "address" IS DISTINCT FROM nullif(btrim("address"), '') OR "factory_address" IS DISTINCT FROM nullif(btrim("factory_address"), '');
--> statement-breakpoint

-- 5. The fields follow the rows: a party's primary contact (none: no contact); a supplier's first active office (Office
-- or Billing: the primary first) and plant (any other type) address
CREATE FUNCTION "party_fields_from_rows"(tenant uuid, kind text, party uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  c record;
  office text;
  plant text;
  was text := current_setting('app.party_mirror', true);
BEGIN
  IF party IS NULL THEN RETURN; END IF;
  SELECT nullif(btrim(concat_ws(' ', k.first_name, k.last_name)), '') AS name, coalesce(k.mobile_no, k.phone) AS phone, k.email_id AS email INTO c
    FROM "public"."dynamic_links" l JOIN "public"."contacts" k ON k.id = l.contact_id
    WHERE l.tenant_id = tenant AND l.parent_type = 'contact' AND l.is_primary AND k.status = 1 AND (CASE WHEN kind = 'supplier' THEN l.supplier_id ELSE l.client_id END) = party LIMIT 1;
  PERFORM set_config('app.party_mirror', 'on', true);
  IF kind = 'supplier' THEN
    SELECT concat_ws(', ', a.address_line1, a.address_line2) INTO office FROM "public"."dynamic_links" l JOIN "public"."addresses" a ON a.id = l.address_id
      WHERE l.tenant_id = tenant AND l.supplier_id = party AND a.status = 1 AND a.address_type IN ('Office', 'Billing') ORDER BY l.is_primary DESC, l.position, a.created_at, a.id LIMIT 1;
    SELECT concat_ws(', ', a.address_line1, a.address_line2) INTO plant FROM "public"."dynamic_links" l JOIN "public"."addresses" a ON a.id = l.address_id
      WHERE l.tenant_id = tenant AND l.supplier_id = party AND a.status = 1 AND a.address_type NOT IN ('Office', 'Billing') ORDER BY l.position, a.created_at, a.id LIMIT 1;
    UPDATE "public"."suppliers" SET "contact_name" = c.name, "contact_phone" = c.phone, "contact_email" = c.email, "address" = office, "factory_address" = plant, "updated_at" = now()
      WHERE tenant_id = tenant AND id = party
        AND ("contact_name", "contact_phone", "contact_email", "address", "factory_address") IS DISTINCT FROM (c.name, c.phone, c.email, office, plant);
  ELSE
    UPDATE "public"."clients" SET "contact_name" = c.name, "contact_phone" = c.phone, "contact_email" = c.email, "updated_at" = now()
      WHERE tenant_id = tenant AND id = party AND ("contact_name", "contact_phone", "contact_email") IS DISTINCT FROM (c.name, c.phone, c.email);
  END IF;
  PERFORM set_config('app.party_mirror', coalesce(was, ''), true);
END
$$;
--> statement-breakpoint
CREATE FUNCTION "dynamic_links_to_fields"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN PERFORM party_fields_from_rows(OLD.tenant_id, OLD.link_doctype, coalesce(OLD.supplier_id, OLD.client_id)); END IF;
  IF TG_OP <> 'DELETE' THEN PERFORM party_fields_from_rows(NEW.tenant_id, NEW.link_doctype, coalesce(NEW.supplier_id, NEW.client_id)); END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "dynamic_links_to_fields" AFTER INSERT OR UPDATE OR DELETE ON "dynamic_links" FOR EACH ROW EXECUTE FUNCTION "dynamic_links_to_fields"();
--> statement-breakpoint
-- An address or contact changed: its parties' fields follow; made inactive, it is no longer anyone's primary
CREATE FUNCTION "address_contact_to_fields"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE l record;
BEGIN
  IF NEW.status <> 1 THEN
    UPDATE "public"."dynamic_links" SET is_primary = false
      WHERE is_primary AND (CASE WHEN TG_TABLE_NAME = 'addresses' THEN address_id ELSE contact_id END) = NEW.id;
  END IF;
  FOR l IN SELECT * FROM "public"."dynamic_links" WHERE (CASE WHEN TG_TABLE_NAME = 'addresses' THEN address_id ELSE contact_id END) = NEW.id LOOP
    PERFORM party_fields_from_rows(l.tenant_id, l.link_doctype, coalesce(l.supplier_id, l.client_id));
  END LOOP;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "addresses_to_fields" AFTER UPDATE ON "addresses" FOR EACH ROW EXECUTE FUNCTION "address_contact_to_fields"();
--> statement-breakpoint
CREATE TRIGGER "contacts_to_fields" AFTER UPDATE ON "contacts" FOR EACH ROW EXECUTE FUNCTION "address_contact_to_fields"();
--> statement-breakpoint

-- 5 (on). The fields written by someone (not by the rows above): the primary contact takes them (made, and linked, when
-- there is none; all three emptied: no primary any more, the person stays a contact); a supplier's first office / plant
-- address takes its text (made, and linked, when there is none; emptied: that address inactive)
CREATE FUNCTION "party_fields_to_rows"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  kind text := TG_ARGV[0];
  cid uuid;
  aid uuid;
  nm text := nullif(btrim(NEW."contact_name"), '');
  ph text := nullif(btrim(NEW."contact_phone"), '');
  em text := nullif(btrim(NEW."contact_email"), '');
  t text;
  typed text;
  had text;
BEGIN
  IF current_setting('app.party_mirror', true) = 'on' THEN RETURN NULL; END IF;
  IF TG_OP = 'INSERT' OR (NEW."contact_name", NEW."contact_phone", NEW."contact_email") IS DISTINCT FROM (OLD."contact_name", OLD."contact_phone", OLD."contact_email") THEN
    SELECT l.contact_id INTO cid FROM "public"."dynamic_links" l
      WHERE l.tenant_id = NEW.tenant_id AND l.parent_type = 'contact' AND l.is_primary AND (CASE WHEN kind = 'supplier' THEN l.supplier_id ELSE l.client_id END) = NEW.id LIMIT 1;
    IF nm IS NULL AND ph IS NULL AND em IS NULL THEN
      IF cid IS NOT NULL THEN UPDATE "public"."dynamic_links" SET is_primary = false WHERE contact_id = cid AND is_primary; END IF;
    ELSIF cid IS NULL THEN
      INSERT INTO "public"."contacts" ("tenant_id", "first_name", "mobile_no", "email_id", "purposes", "created_by")
        VALUES (NEW.tenant_id, left(coalesce(nm, em, ph), 100), ph, em, '{general}', NEW.created_by) RETURNING id INTO cid;
      INSERT INTO "public"."dynamic_links" ("tenant_id", "parent_type", "contact_id", "link_doctype", "supplier_id", "client_id", "is_primary")
        VALUES (NEW.tenant_id, 'contact', cid, kind, CASE WHEN kind = 'supplier' THEN NEW.id END, CASE WHEN kind = 'client' THEN NEW.id END, true);
    ELSE
      UPDATE "public"."contacts" SET "first_name" = left(coalesce(nm, em, ph), 100), "last_name" = NULL, "mobile_no" = ph, "email_id" = em WHERE id = cid;
    END IF;
  END IF;
  IF kind <> 'supplier' THEN RETURN NULL; END IF;
  FOREACH t IN ARRAY ARRAY['Office', 'Plant'] LOOP
    typed := nullif(btrim(CASE WHEN t = 'Office' THEN NEW."address" ELSE NEW."factory_address" END), '');
    had := CASE WHEN TG_OP = 'INSERT' THEN NULL WHEN t = 'Office' THEN nullif(btrim(OLD."address"), '') ELSE nullif(btrim(OLD."factory_address"), '') END;
    CONTINUE WHEN typed IS NOT DISTINCT FROM had;
    aid := NULL;
    SELECT a.id INTO aid FROM "public"."dynamic_links" l JOIN "public"."addresses" a ON a.id = l.address_id
      WHERE l.tenant_id = NEW.tenant_id AND l.supplier_id = NEW.id AND a.status = 1
        AND (CASE WHEN t = 'Office' THEN a.address_type IN ('Office', 'Billing') ELSE a.address_type NOT IN ('Office', 'Billing') END)
      ORDER BY l.is_primary DESC, l.position, a.created_at, a.id LIMIT 1;
    IF typed IS NULL THEN
      IF aid IS NOT NULL THEN UPDATE "public"."addresses" SET "status" = 0 WHERE id = aid; END IF;
    ELSIF aid IS NULL THEN
      INSERT INTO "public"."addresses" ("tenant_id", "address_type", "address_line1", "country", "state", "city", "pincode", "created_by")
        VALUES (NEW.tenant_id, t, typed, coalesce(NEW."country", 'India'), CASE WHEN t = 'Office' THEN NEW."state" END, CASE WHEN t = 'Office' THEN NEW."city" END,
          CASE WHEN t = 'Office' THEN NEW."pincode" END, NEW.created_by) RETURNING id INTO aid;
      INSERT INTO "public"."dynamic_links" ("tenant_id", "parent_type", "address_id", "link_doctype", "supplier_id", "is_primary", "position")
        VALUES (NEW.tenant_id, 'address', aid, 'supplier', NEW.id,
          NOT EXISTS (SELECT 1 FROM "public"."dynamic_links" x WHERE x.tenant_id = NEW.tenant_id AND x.supplier_id = NEW.id AND x.parent_type = 'address' AND x.is_primary),
          coalesce((SELECT max(x.position) + 1 FROM "public"."dynamic_links" x WHERE x.tenant_id = NEW.tenant_id AND x.supplier_id = NEW.id AND x.parent_type = 'address'), 0));
    ELSE
      UPDATE "public"."addresses" SET "address_line1" = typed, "address_line2" = NULL WHERE id = aid;
    END IF;
  END LOOP;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "suppliers_fields_to_rows" AFTER INSERT OR UPDATE OF "contact_name", "contact_phone", "contact_email", "address", "factory_address" ON "suppliers" FOR EACH ROW EXECUTE FUNCTION "party_fields_to_rows"('supplier');
--> statement-breakpoint
CREATE TRIGGER "clients_fields_to_rows" AFTER INSERT OR UPDATE OF "contact_name", "contact_phone", "contact_email" ON "clients" FOR EACH ROW EXECUTE FUNCTION "party_fields_to_rows"('client');
