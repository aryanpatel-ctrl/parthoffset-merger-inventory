-- Payment terms as ERPNext keeps them (report 2026-12-01 item 12; owner 2026-12-01: "the same as ERPNext"). They were
-- a kind of the Reasons master (payment_term, 0187): words only (on dev no row at all: the code's starting list stood in).
-- Now, as ERPNext's two masters:
--   1. payment_terms (ERPNext: Payment Term): one way of paying a part of a bill: its name, its invoice portion (%),
--      what its due date is based on (ERPNext's three words: Day(s) after invoice date, Day(s) after the end of the
--      invoice month, Month(s) after the end of the invoice month), its credit days and months, a description
--   2. payment_terms_templates (ERPNext: Payment Terms Template) with its schedule payment_terms_template_details (the
--      Payment Terms rows: a term, its description, due date based on, credit days and months, invoice portion), the
--      portions of a template adding up to 100% (a deferred constraint trigger: checked at commit, as ERPNext checks at
--      save). A template keeps a code too (net_30 …): the stable key the RFQs, quotes, POs and the setting
--      purchasing.default_payment_terms kept before; it never changes, the name may
--   3. Every company starts with the list the code had: one Payment Term and one template of one 100% row for each
--      (Advance, Cash on delivery, Immediate: 0 days; Net 7 … Net 90: their days after the invoice date); a company that
--      had its own Reasons rows keeps those. A new company gets them as it is made (a trigger, like 0196's units)
--   4. Links: suppliers and clients link a template (payment_terms_template_id). The supplier's code column stays,
--      equal to its template's code both ways (a trigger: the old forms, the data move and scripts write the code).
--      RFQs, quotes and POs link the template they chose (payment_terms_template_id, filled from the code they keep by
--      a trigger); the code stays as the document's own words. Codes held that the list lacks: a supplier's typed days
--      ("120") are Net 120 days (active); other words an inactive template (and term) of their own, so nothing is lost
--   5. The Reasons kind payment_term goes (its rows are templates now); the reasons check loses it
--   6. Rights paymentTerm_* (Payment Term) and paymentTermsTemplate_* (Payment Terms Template), read / create / update,
--      to every role that holds supplier_read / supplier_create / supplier_update

CREATE TABLE "payment_terms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"payment_term_name" text NOT NULL,
	"invoice_portion" numeric(5, 2) DEFAULT 100 NOT NULL,
	"due_date_based_on" text DEFAULT 'Day(s) after invoice date' NOT NULL,
	"credit_days" integer DEFAULT 0 NOT NULL,
	"credit_months" integer DEFAULT 0 NOT NULL,
	"description" text,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_terms_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "payment_terms_status" CHECK ("payment_terms"."status" in (0, 1)),
	CONSTRAINT "payment_terms_name" CHECK (btrim("payment_terms"."payment_term_name") <> '' and "payment_terms"."payment_term_name" = btrim("payment_terms"."payment_term_name") and length("payment_terms"."payment_term_name") <= 100),
	CONSTRAINT "payment_terms_invoice_portion" CHECK ("payment_terms"."invoice_portion" > 0 and "payment_terms"."invoice_portion" <= 100),
	CONSTRAINT "payment_terms_due_date_based_on" CHECK ("payment_terms"."due_date_based_on" in ('Day(s) after invoice date', 'Day(s) after the end of the invoice month', 'Month(s) after the end of the invoice month')),
	CONSTRAINT "payment_terms_credit" CHECK ("payment_terms"."credit_days" between 0 and 999 and "payment_terms"."credit_months" between 0 and 36)
);
--> statement-breakpoint
ALTER TABLE "payment_terms" ADD CONSTRAINT "payment_terms_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "payment_terms_tenant_name" ON "payment_terms" USING btree ("tenant_id",lower("payment_term_name"));
--> statement-breakpoint
CREATE TRIGGER "payment_terms_updated_at" BEFORE UPDATE ON "payment_terms" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "payment_terms" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "payment_terms" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "payment_terms" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE TABLE "payment_terms_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"template_name" text NOT NULL,
	"allocate_payment_based_on_payment_terms" boolean DEFAULT false NOT NULL,
	"description" text,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_terms_templates_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "payment_terms_templates_tenant_code" UNIQUE("tenant_id","code"),
	CONSTRAINT "payment_terms_templates_status" CHECK ("payment_terms_templates"."status" in (0, 1)),
	CONSTRAINT "payment_terms_templates_code" CHECK ("payment_terms_templates"."code" ~ '^[a-z0-9][a-z0-9_-]{0,19}$'),
	CONSTRAINT "payment_terms_templates_name" CHECK (btrim("payment_terms_templates"."template_name") <> '' and "payment_terms_templates"."template_name" = btrim("payment_terms_templates"."template_name") and length("payment_terms_templates"."template_name") <= 100)
);
--> statement-breakpoint
ALTER TABLE "payment_terms_templates" ADD CONSTRAINT "payment_terms_templates_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "payment_terms_templates_tenant_name" ON "payment_terms_templates" USING btree ("tenant_id",lower("template_name"));
--> statement-breakpoint
CREATE TRIGGER "payment_terms_templates_updated_at" BEFORE UPDATE ON "payment_terms_templates" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "payment_terms_templates" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "payment_terms_templates" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "payment_terms_templates" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE TABLE "payment_terms_template_details" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"payment_term_id" uuid NOT NULL,
	"description" text,
	"invoice_portion" numeric(5, 2) NOT NULL,
	"due_date_based_on" text DEFAULT 'Day(s) after invoice date' NOT NULL,
	"credit_days" integer DEFAULT 0 NOT NULL,
	"credit_months" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "payment_terms_template_details_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "payment_terms_template_details_line_no_positive" CHECK ("payment_terms_template_details"."line_no" > 0),
	CONSTRAINT "payment_terms_template_details_invoice_portion" CHECK ("payment_terms_template_details"."invoice_portion" > 0 and "payment_terms_template_details"."invoice_portion" <= 100),
	CONSTRAINT "payment_terms_template_details_due_date_based_on" CHECK ("payment_terms_template_details"."due_date_based_on" in ('Day(s) after invoice date', 'Day(s) after the end of the invoice month', 'Month(s) after the end of the invoice month')),
	CONSTRAINT "payment_terms_template_details_credit" CHECK ("payment_terms_template_details"."credit_days" between 0 and 999 and "payment_terms_template_details"."credit_months" between 0 and 36)
);
--> statement-breakpoint
ALTER TABLE "payment_terms_template_details" ADD CONSTRAINT "payment_terms_template_details_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payment_terms_template_details" ADD CONSTRAINT "payment_terms_template_details_template_fk" FOREIGN KEY ("tenant_id","template_id") REFERENCES "public"."payment_terms_templates"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payment_terms_template_details" ADD CONSTRAINT "payment_terms_template_details_payment_term_fk" FOREIGN KEY ("tenant_id","payment_term_id") REFERENCES "public"."payment_terms"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "payment_terms_template_details_template_id_fk_idx" ON "payment_terms_template_details" USING btree ("tenant_id","template_id");
--> statement-breakpoint
CREATE INDEX "payment_terms_template_details_payment_term_id_fk_idx" ON "payment_terms_template_details" USING btree ("tenant_id","payment_term_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "payment_terms_template_details_line_no" ON "payment_terms_template_details" USING btree ("template_id","line_no");
--> statement-breakpoint
CREATE TRIGGER "payment_terms_template_details_line_no" BEFORE INSERT ON "payment_terms_template_details" FOR EACH ROW EXECUTE FUNCTION "next_line_no"('template_id');
--> statement-breakpoint
ALTER TABLE "payment_terms_template_details" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "payment_terms_template_details" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "payment_terms_template_details" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- A template's schedule pays the whole bill: at least one row, the portions adding up to 100%. Checked at commit (the
-- rows of one save are written one by one), whoever writes them
CREATE FUNCTION "payment_terms_template_portions"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  tid uuid;
  total numeric;
  n integer;
  nm text;
BEGIN
  IF TG_TABLE_NAME = 'payment_terms_templates' THEN tid := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN tid := OLD.template_id;
  ELSE tid := NEW.template_id;
  END IF;
  SELECT template_name INTO nm FROM "public"."payment_terms_templates" WHERE id = tid;
  IF nm IS NULL THEN RETURN NULL; END IF;
  SELECT coalesce(sum(invoice_portion), 0), count(*) INTO total, n FROM "public"."payment_terms_template_details" WHERE template_id = tid;
  IF n = 0 THEN
    RAISE EXCEPTION 'Payment Terms Template "%" needs at least one row in its Payment Terms', nm USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_terms_template_portions';
  END IF;
  IF total <> 100 THEN
    RAISE EXCEPTION '%', format('Payment Terms Template "%s": the invoice portions add up to %s%%, not 100%%', nm, rtrim(rtrim(total::text, '0'), '.'))
      USING ERRCODE = 'check_violation', CONSTRAINT = 'payment_terms_template_portions';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "payment_terms_template_details_portions" AFTER INSERT OR UPDATE OR DELETE ON "payment_terms_template_details" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "payment_terms_template_portions"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "payment_terms_templates_portions" AFTER INSERT ON "payment_terms_templates" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "payment_terms_template_portions"();
--> statement-breakpoint

-- 3. The starting list (modules/purchasing/domain/payment-terms STARTING_PAYMENT_TERMS; a test keeps the two the same)
CREATE FUNCTION "starting_payment_terms"() RETURNS TABLE ("code" text, "name" text, "credit_days" integer, "description" text, "ord" integer)
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  VALUES ('advance', 'Advance', 0, 'Paid before the goods are sent', 1), ('cod', 'Cash on delivery', 0, 'Paid when the goods are delivered', 2),
    ('immediate', 'Immediate', 0, NULL::text, 3), ('net_7', 'Net 7 days', 7, NULL, 4), ('net_15', 'Net 15 days', 15, NULL, 5), ('net_30', 'Net 30 days', 30, NULL, 6),
    ('net_45', 'Net 45 days', 45, NULL, 7), ('net_60', 'Net 60 days', 60, NULL, 8), ('net_90', 'Net 90 days', 90, NULL, 9)
$$;
--> statement-breakpoint
-- One Payment Term and one template of one 100% row, for a company and a code: made when the company has no template of
-- the code; the term found by its name (a term of that name already there is used)
CREATE FUNCTION "payment_terms_template_add"(tenant uuid, tcode text, tname text, days integer, active integer, words text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  term uuid;
  tmpl uuid;
BEGIN
  SELECT id INTO tmpl FROM "public"."payment_terms_templates" WHERE tenant_id = tenant AND code = tcode;
  IF tmpl IS NOT NULL THEN RETURN tmpl; END IF;
  SELECT id INTO term FROM "public"."payment_terms" WHERE tenant_id = tenant AND lower(payment_term_name) = lower(tname);
  IF term IS NULL THEN
    INSERT INTO "public"."payment_terms" (tenant_id, payment_term_name, credit_days, description, status) VALUES (tenant, tname, days, words, active) RETURNING id INTO term;
  END IF;
  INSERT INTO "public"."payment_terms_templates" (tenant_id, code, template_name, description, status)
    VALUES (tenant, tcode, CASE WHEN EXISTS (SELECT 1 FROM "public"."payment_terms_templates" x WHERE x.tenant_id = tenant AND lower(x.template_name) = lower(tname)) THEN left(tname, 92) || ' (' || tcode || ')' ELSE tname END, words, active)
    RETURNING id INTO tmpl;
  INSERT INTO "public"."payment_terms_template_details" (tenant_id, template_id, payment_term_id, invoice_portion, due_date_based_on, credit_days, description)
    VALUES (tenant, tmpl, term, 100, 'Day(s) after invoice date', days, words);
  RETURN tmpl;
END
$$;
--> statement-breakpoint
-- A company's own rows of the Reasons kind: kept, with the days their code says (net_<n>: n)
SELECT payment_terms_template_add(r.tenant_id, left(lower(r.code), 20), btrim(r.label), coalesce(least(substring(lower(r.code) from '^net_([0-9]{1,3})$')::int, 999), 0), r.status, NULL)
  FROM (SELECT DISTINCT ON (tenant_id, lower(code)) * FROM "reasons" WHERE kind = 'payment_term' AND lower(code) ~ '^[a-z0-9][a-z0-9_-]{0,19}$' ORDER BY tenant_id, lower(code), created_at) r;
--> statement-breakpoint
-- A company with none of its own: the starting list
SELECT payment_terms_template_add(t.id, s.code, s.name, s.credit_days, 1, s.description)
  FROM "tenants" t CROSS JOIN starting_payment_terms() s
  WHERE NOT EXISTS (SELECT 1 FROM "reasons" r WHERE r.tenant_id = t.id AND r.kind = 'payment_term')
  ORDER BY t.id, s.ord;
--> statement-breakpoint

-- 4. The codes suppliers and documents hold that the list lacks. A supplier's typed days become their code first
UPDATE "suppliers" s SET "payment_terms" = CASE WHEN x.n = 0 THEN 'immediate' ELSE 'net_' || x.n END, "updated_at" = now() FROM (
  SELECT id, substring(lower(btrim("payment_terms")) from '^(?:net[ _-]?)?([0-9]{1,3})(?: ?days?)?$')::int AS n FROM "suppliers"
  WHERE lower(btrim("payment_terms")) ~ '^(net[ _-]?)?[0-9]{1,3}( ?days?)?$'
) x WHERE x.id = s.id AND s."payment_terms" IS DISTINCT FROM (CASE WHEN x.n = 0 THEN 'immediate' ELSE 'net_' || x.n END);
--> statement-breakpoint
SELECT payment_terms_template_add(x.tenant_id, x.code, 'Net ' || substring(x.code from 5)::int || ' days', substring(x.code from 5)::int, 1, 'Made by migration 0216 from a supplier''s terms')
  FROM (SELECT DISTINCT tenant_id, "payment_terms" AS code FROM "suppliers" WHERE "payment_terms" ~ '^net_[0-9]{1,3}$') x;
--> statement-breakpoint
-- Other typed words: a code from their letters and digits
CREATE FUNCTION "payment_term_code_of"(text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN $1 ~ '^[a-z0-9][a-z0-9_-]{0,19}$' THEN $1
    ELSE coalesce(nullif(rtrim(left(btrim(regexp_replace(lower(coalesce($1, '')), '[^a-z0-9]+', '_', 'g'), '_'), 20), '_'), ''), 'typed') END
$$;
--> statement-breakpoint
UPDATE "suppliers" SET "payment_terms" = NULL, "updated_at" = now() WHERE "payment_terms" IS NOT NULL AND btrim("payment_terms") = '';
--> statement-breakpoint
UPDATE "suppliers" s SET "payment_terms" = payment_term_code_of(s."payment_terms"), "updated_at" = now()
  WHERE s."payment_terms" IS NOT NULL AND s."payment_terms" <> payment_term_code_of(s."payment_terms")
    AND NOT EXISTS (SELECT 1 FROM "payment_terms_templates" p WHERE p.tenant_id = s.tenant_id AND p.code = s."payment_terms");
--> statement-breakpoint
-- Every code still unknown (a supplier's typed words, a document's code such as the data move's as_agreed): an inactive
-- template (and term), named by the words ("As agreed" for as_agreed)
SELECT payment_terms_template_add(x.tenant_id, x.code, left(initcap(replace(x.code, '_', ' ')), 100), 0, 0, 'Made by migration 0216: a code a supplier or a document held that the list lacked')
  FROM (
    SELECT DISTINCT tenant_id, code FROM (
      SELECT tenant_id, "payment_terms" AS code FROM "suppliers" WHERE "payment_terms" IS NOT NULL
      UNION ALL SELECT tenant_id, "payment_terms" FROM "rfqs" WHERE "payment_terms" ~ '^[a-z0-9][a-z0-9_-]{0,19}$'
      UNION ALL SELECT tenant_id, "payment_terms" FROM "quotes" WHERE "payment_terms" ~ '^[a-z0-9][a-z0-9_-]{0,19}$'
      UNION ALL SELECT tenant_id, "payment_terms" FROM "purchase_orders" WHERE "payment_terms" ~ '^[a-z0-9][a-z0-9_-]{0,19}$'
    ) y WHERE NOT EXISTS (SELECT 1 FROM "payment_terms_templates" p WHERE p.tenant_id = y.tenant_id AND p.code = y.code)
  ) x;
--> statement-breakpoint
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT p.code, p.template_name, p.status, (SELECT count(*) FROM "suppliers" s WHERE s.tenant_id = p.tenant_id AND s."payment_terms" = p.code) AS n
    FROM "payment_terms_templates" p WHERE p.description LIKE 'Made by migration 0216%' ORDER BY p.code LOOP
    RAISE NOTICE '0216 Payment Terms Template % "%" added (%; % suppliers)', r.code, r.template_name, CASE WHEN r.status = 1 THEN 'active' ELSE 'inactive' END, r.n;
  END LOOP;
END $$;
--> statement-breakpoint

-- 4 (on). The links. A supplier's template and code agree, whoever writes it: the template given gives the code; the
-- code written gives the template (a code no template has is refused, as a foreign key)
ALTER TABLE "suppliers" ADD COLUMN "payment_terms_template_id" uuid;
--> statement-breakpoint
UPDATE "suppliers" s SET "payment_terms_template_id" = p.id FROM "payment_terms_templates" p WHERE p.tenant_id = s.tenant_id AND p.code = s."payment_terms";
--> statement-breakpoint
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_payment_terms_template_fk" FOREIGN KEY ("tenant_id","payment_terms_template_id") REFERENCES "public"."payment_terms_templates"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "suppliers_payment_terms_template_id_fk_idx" ON "suppliers" USING btree ("tenant_id","payment_terms_template_id");
--> statement-breakpoint
CREATE FUNCTION "supplier_payment_terms_template"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  found uuid;
  c text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."payment_terms_template_id" IS DISTINCT FROM OLD."payment_terms_template_id" AND NEW."payment_terms" IS NOT DISTINCT FROM OLD."payment_terms" THEN
    IF NEW."payment_terms_template_id" IS NULL THEN NEW."payment_terms" := NULL; RETURN NEW; END IF;
    SELECT code INTO c FROM "public"."payment_terms_templates" WHERE tenant_id = NEW.tenant_id AND id = NEW."payment_terms_template_id";
    NEW."payment_terms" := c;
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' AND NEW."payment_terms_template_id" IS NOT NULL AND NEW."payment_terms" IS NULL THEN
    SELECT code INTO c FROM "public"."payment_terms_templates" WHERE tenant_id = NEW.tenant_id AND id = NEW."payment_terms_template_id";
    NEW."payment_terms" := c;
    RETURN NEW;
  END IF;
  IF NEW."payment_terms" IS NULL THEN NEW."payment_terms_template_id" := NULL; RETURN NEW; END IF;
  SELECT id INTO found FROM "public"."payment_terms_templates" WHERE tenant_id = NEW.tenant_id AND code = NEW."payment_terms";
  IF found IS NULL THEN
    RAISE EXCEPTION 'suppliers.payment_terms: "%" is not the code of a Payment Terms Template of this company', NEW."payment_terms"
      USING ERRCODE = 'foreign_key_violation', TABLE = 'suppliers', COLUMN = 'payment_terms', CONSTRAINT = 'suppliers_payment_terms_template_fk';
  END IF;
  NEW."payment_terms_template_id" := found;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "suppliers_payment_terms_template" BEFORE INSERT OR UPDATE OF "payment_terms", "payment_terms_template_id" ON "suppliers" FOR EACH ROW EXECUTE FUNCTION "supplier_payment_terms_template"();
--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "payment_terms_template_id" uuid;
--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_payment_terms_template_fk" FOREIGN KEY ("tenant_id","payment_terms_template_id") REFERENCES "public"."payment_terms_templates"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "clients_payment_terms_template_id_fk_idx" ON "clients" USING btree ("tenant_id","payment_terms_template_id");
--> statement-breakpoint
-- A document's template: the one of the code it keeps (none when no template has it: an old document's own words)
CREATE FUNCTION "document_payment_terms_template"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."payment_terms" IS NOT DISTINCT FROM OLD."payment_terms" AND NEW."payment_terms_template_id" IS NOT NULL THEN RETURN NEW; END IF;
  SELECT id INTO NEW."payment_terms_template_id" FROM "public"."payment_terms_templates" WHERE tenant_id = NEW.tenant_id AND code = NEW."payment_terms";
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER TABLE "rfqs" ADD COLUMN "payment_terms_template_id" uuid;
--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "payment_terms_template_id" uuid;
--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD COLUMN "payment_terms_template_id" uuid;
--> statement-breakpoint
UPDATE "rfqs" d SET "payment_terms_template_id" = p.id FROM "payment_terms_templates" p WHERE p.tenant_id = d.tenant_id AND p.code = d."payment_terms";
--> statement-breakpoint
UPDATE "quotes" d SET "payment_terms_template_id" = p.id FROM "payment_terms_templates" p WHERE p.tenant_id = d.tenant_id AND p.code = d."payment_terms";
--> statement-breakpoint
UPDATE "purchase_orders" d SET "payment_terms_template_id" = p.id FROM "payment_terms_templates" p WHERE p.tenant_id = d.tenant_id AND p.code = d."payment_terms";
--> statement-breakpoint
ALTER TABLE "rfqs" ADD CONSTRAINT "rfqs_payment_terms_template_fk" FOREIGN KEY ("tenant_id","payment_terms_template_id") REFERENCES "public"."payment_terms_templates"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_payment_terms_template_fk" FOREIGN KEY ("tenant_id","payment_terms_template_id") REFERENCES "public"."payment_terms_templates"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_payment_terms_template_fk" FOREIGN KEY ("tenant_id","payment_terms_template_id") REFERENCES "public"."payment_terms_templates"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "rfqs_payment_terms_template_id_fk_idx" ON "rfqs" USING btree ("tenant_id","payment_terms_template_id");
--> statement-breakpoint
CREATE INDEX "quotes_payment_terms_template_id_fk_idx" ON "quotes" USING btree ("tenant_id","payment_terms_template_id");
--> statement-breakpoint
CREATE INDEX "purchase_orders_payment_terms_template_id_fk_idx" ON "purchase_orders" USING btree ("tenant_id","payment_terms_template_id");
--> statement-breakpoint
CREATE TRIGGER "rfqs_payment_terms_template" BEFORE INSERT OR UPDATE OF "payment_terms" ON "rfqs" FOR EACH ROW EXECUTE FUNCTION "document_payment_terms_template"();
--> statement-breakpoint
CREATE TRIGGER "quotes_payment_terms_template" BEFORE INSERT OR UPDATE OF "payment_terms" ON "quotes" FOR EACH ROW EXECUTE FUNCTION "document_payment_terms_template"();
--> statement-breakpoint
CREATE TRIGGER "purchase_orders_payment_terms_template" BEFORE INSERT OR UPDATE OF "payment_terms" ON "purchase_orders" FOR EACH ROW EXECUTE FUNCTION "document_payment_terms_template"();
--> statement-breakpoint

-- 3 (on). A new company gets the starting list as it is made (its own rows: the trigger acts as the company, then puts
-- back whom the transaction acted as)
CREATE FUNCTION "tenant_starting_payment_terms"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  was text := current_setting('app.tenant_id', true);
BEGIN
  PERFORM set_config('app.tenant_id', NEW.id::text, true);
  PERFORM public.payment_terms_template_add(NEW.id, s.code, s.name, s.credit_days, 1, s.description) FROM public.starting_payment_terms() s ORDER BY s.ord;
  PERFORM set_config('app.tenant_id', coalesce(was, ''), true);
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "tenants_starting_payment_terms" AFTER INSERT ON "tenants" FOR EACH ROW EXECUTE FUNCTION "tenant_starting_payment_terms"();
--> statement-breakpoint

-- 5. The Reasons kind goes (its rows are templates now); the check loses the kind, whatever else it lists
DELETE FROM "reasons" WHERE "kind" = 'payment_term';
--> statement-breakpoint
DO $$
DECLARE def text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint WHERE conname = 'reasons_kind' AND conrelid = 'public.reasons'::regclass;
  IF def IS NULL OR position('''payment_term''' in def) = 0 THEN RETURN; END IF;
  def := regexp_replace(def, '''payment_term''::text,\s*', '');
  def := regexp_replace(def, ',\s*''payment_term''::text', '');
  EXECUTE 'ALTER TABLE "reasons" DROP CONSTRAINT "reasons_kind"';
  EXECUTE 'ALTER TABLE "reasons" ADD CONSTRAINT "reasons_kind" ' || def;
END $$;
--> statement-breakpoint

-- 6. Rights, as the supplier master's
UPDATE "roles" r SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest(r."permissions" || ARRAY(
    SELECT w || substr(x, length('supplier_') + 1) FROM unnest(r."permissions") AS x CROSS JOIN (VALUES ('paymentTerm_'), ('paymentTermsTemplate_')) AS v(w)
    WHERE x in ('supplier_read', 'supplier_create', 'supplier_update')
  )) AS p
), "updated_at" = now()
WHERE r."permissions" && ARRAY['supplier_read', 'supplier_create', 'supplier_update']::text[];
