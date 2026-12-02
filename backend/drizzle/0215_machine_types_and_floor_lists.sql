-- Machine Type master, and the machine's plate type, a die's type and an employee's role from masters (report
-- 2026-12-01 items 10 and the Employee row of section 2; ERPNext: Workstation Type, and Link fields for the rest):
--   1. Master › Machine Types: a code and a name once per company, the hours such a machine usually works a day (a new
--      machine of the type starts with them), words; made inactive, never deleted. machines.machine_type (typed text:
--      dev has 4 spellings) becomes machines.machine_type_id, a link; each typed name became a row (one per name however
--      cased, spelled as most machines had it)
--   2. A machine's plate type and an offset die's die type are Reasons master kinds (plate_type, die_type: the lists the
--      2026-11-21 work keeps there, beside floor_role and transport_mode), linked by id like 0192's reasons. A typed
--      value became a row of its kind; a plate type that was a stray record id of the old app (24 hex characters) is no
--      plate type: kept in the machine's extra details as it was, and listed
--   3. floor_people.role (a Reasons code of kind floor_role, as text) becomes floor_people.role_id, a link. A company
--      with employees and none of its own roles gets the starting list (operator, assistant, helper, supervisor) as rows
--      first, as the forms used; a role the list lacks is added inactive
--   4. A reason link of a kind is checked by the database (reason_kind_is): a downtime reason is not a plate type
--   5. Rights machineType_* to every role that holds the machine master's (machine_read, _create, _update)

-- 4. A reason link must be a reason of its kind (the column, the kind)
CREATE FUNCTION "reason_kind_is"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  col text := TG_ARGV[0];
  want text := TG_ARGV[1];
  given uuid;
  was uuid;
  found text;
BEGIN
  EXECUTE format('SELECT ($1).%I', col) USING NEW INTO given;
  IF given IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' THEN
    EXECUTE format('SELECT ($1).%I', col) USING OLD INTO was;
    IF was IS NOT DISTINCT FROM given THEN RETURN NEW; END IF;
  END IF;
  SELECT r.kind INTO found FROM public.reasons r WHERE r.tenant_id = NEW.tenant_id AND r.id = given;
  IF found IS DISTINCT FROM want THEN
    RAISE EXCEPTION '%.%: % is not a % of Master › Reasons', TG_TABLE_NAME, col, given, want
      USING ERRCODE = 'foreign_key_violation', TABLE = TG_TABLE_NAME, COLUMN = col;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "reason_kind_is"() FROM PUBLIC;
--> statement-breakpoint
-- The two new kinds (the check is rebuilt from what it holds, so another migration's kinds stay)
DO $$
DECLARE def text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint WHERE conname = 'reasons_kind' AND conrelid = 'public.reasons'::regclass;
  IF def IS NULL OR position('''plate_type''' in def) > 0 THEN RETURN; END IF;
  def := replace(def, 'ARRAY[', 'ARRAY[''plate_type''::text, ''die_type''::text, ');
  EXECUTE 'ALTER TABLE "reasons" DROP CONSTRAINT "reasons_kind"';
  EXECUTE 'ALTER TABLE "reasons" ADD CONSTRAINT "reasons_kind" ' || def;
END $$;
--> statement-breakpoint

-- 1. Master › Machine Types
CREATE TABLE "machine_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"working_hours_per_day" numeric(4, 2),
	"description" text,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "machine_types_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "machine_types_status" CHECK ("machine_types"."status" in (0, 1)),
	CONSTRAINT "machine_types_code_form" CHECK ("machine_types"."code" ~ '^[A-Z0-9][A-Z0-9_-]{0,19}$'),
	CONSTRAINT "machine_types_name" CHECK ("machine_types"."name" = btrim("machine_types"."name") and length("machine_types"."name") between 1 and 60),
	CONSTRAINT "machine_types_hours" CHECK ("machine_types"."working_hours_per_day" is null or ("machine_types"."working_hours_per_day" > 0 and "machine_types"."working_hours_per_day" <= 24))
);
--> statement-breakpoint
ALTER TABLE "machine_types" ADD CONSTRAINT "machine_types_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "machine_types_code" ON "machine_types" USING btree ("tenant_id","code");
--> statement-breakpoint
CREATE UNIQUE INDEX "machine_types_name_key" ON "machine_types" USING btree ("tenant_id",lower("name"));
--> statement-breakpoint
CREATE TRIGGER "machine_types_updated_at" BEFORE UPDATE ON "machine_types" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "machine_types" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "machine_types" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "machine_types" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- A code made from a name: capitals, digits and _ (20 at most; a second name giving the same code takes _2, _3 …)
INSERT INTO "machine_types" ("tenant_id", "code", "name")
  SELECT x.tenant_id,
    CASE WHEN row_number() OVER (PARTITION BY x.tenant_id, x.base ORDER BY x.name) = 1 THEN x.base
      ELSE left(x.base, 16) || '_' || row_number() OVER (PARTITION BY x.tenant_id, x.base ORDER BY x.name) END,
    x.name
  FROM (
    SELECT DISTINCT ON (y.tenant_id, lower(y.name)) y.tenant_id, y.name,
      coalesce(nullif(left(btrim(regexp_replace(upper(y.name), '[^A-Z0-9]+', '_', 'g'), '_'), 20), ''), 'TYPE') AS base
    FROM (
      SELECT "tenant_id", left(btrim(regexp_replace("machine_type", '\s+', ' ', 'g')), 60) AS name, count(*) AS c FROM "machines"
      WHERE nullif(btrim("machine_type"), '') IS NOT NULL GROUP BY 1, 2
    ) y
    ORDER BY y.tenant_id, lower(y.name), y.c DESC, y.name
  ) x
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "machine_type_id" uuid;
--> statement-breakpoint
UPDATE "machines" m SET "machine_type_id" = t.id FROM "machine_types" t
  WHERE t.tenant_id = m.tenant_id AND lower(t.name) = lower(left(btrim(regexp_replace(m."machine_type", '\s+', ' ', 'g')), 60));
--> statement-breakpoint
ALTER TABLE "machines" ADD CONSTRAINT "machines_machine_type_fk" FOREIGN KEY ("tenant_id","machine_type_id") REFERENCES "public"."machine_types"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "machines_machine_type_id_fk_idx" ON "machines" USING btree ("tenant_id","machine_type_id");
--> statement-breakpoint
ALTER TABLE "machines" DROP COLUMN "machine_type";
--> statement-breakpoint

-- 2. Plate types and die types: Reasons master rows (a code from the words, up to 20 capitals, digits, _ or -)
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT id, code, name, plate_type FROM "machines" WHERE btrim(coalesce("plate_type", '')) ~ '^[0-9a-fA-F]{24}$' LOOP
    RAISE NOTICE '0215: machine % % plate type "%" is a record id of the old app, not a plate type: kept in its extra details', r.code, r.name, r.plate_type;
  END LOOP;
END $$;
--> statement-breakpoint
UPDATE "machines" SET "extra_details" = coalesce("extra_details", '{}'::jsonb) || jsonb_build_object('plate type', btrim("plate_type")), "plate_type" = NULL
  WHERE btrim(coalesce("plate_type", '')) ~ '^[0-9a-fA-F]{24}$';
--> statement-breakpoint
INSERT INTO "reasons" ("tenant_id", "kind", "code", "label")
  SELECT x.tenant_id, x.kind,
    CASE WHEN row_number() OVER (PARTITION BY x.tenant_id, x.kind, x.base ORDER BY x.label) = 1 THEN x.base
      ELSE left(x.base, 16) || '_' || row_number() OVER (PARTITION BY x.tenant_id, x.kind, x.base ORDER BY x.label) END,
    x.label
  FROM (
    SELECT DISTINCT ON (y.tenant_id, y.kind, lower(y.label)) y.tenant_id, y.kind, y.label,
      coalesce(nullif(left(btrim(regexp_replace(upper(y.label), '[^A-Z0-9]+', '_', 'g'), '_'), 20), ''), 'OTHER') AS base
    FROM (
      SELECT "tenant_id", 'plate_type' AS kind, left(btrim(regexp_replace("plate_type", '\s+', ' ', 'g')), 100) AS label FROM "machines" WHERE nullif(btrim("plate_type"), '') IS NOT NULL
      UNION ALL SELECT "tenant_id", 'die_type', left(btrim(regexp_replace("die_type", '\s+', ' ', 'g')), 100) FROM "tools" WHERE nullif(btrim("die_type"), '') IS NOT NULL
    ) y
    ORDER BY y.tenant_id, y.kind, lower(y.label), y.label
  ) x
  WHERE NOT EXISTS (SELECT 1 FROM "reasons" o WHERE o.tenant_id = x.tenant_id AND o.kind = x.kind AND (lower(o.label) = lower(x.label) OR o.code = x.base))
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "plate_type_id" uuid;
--> statement-breakpoint
UPDATE "machines" m SET "plate_type_id" = r.id FROM "reasons" r
  WHERE r.tenant_id = m.tenant_id AND r.kind = 'plate_type' AND nullif(btrim(m."plate_type"), '') IS NOT NULL
    AND (lower(r.label) = lower(left(btrim(regexp_replace(m."plate_type", '\s+', ' ', 'g')), 100)) OR upper(r.code) = upper(btrim(m."plate_type")) OR r.code = left(btrim(regexp_replace(upper(m."plate_type"), '[^A-Z0-9]+', '_', 'g'), '_'), 20));
--> statement-breakpoint
-- Anything not linked (none expected) is kept as typed, in the machine's extra details
UPDATE "machines" SET "extra_details" = coalesce("extra_details", '{}'::jsonb) || jsonb_build_object('plate type', btrim("plate_type"))
  WHERE "plate_type_id" IS NULL AND nullif(btrim("plate_type"), '') IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "tools" ADD COLUMN "die_type_id" uuid;
--> statement-breakpoint
UPDATE "tools" t SET "die_type_id" = r.id FROM "reasons" r
  WHERE r.tenant_id = t.tenant_id AND r.kind = 'die_type' AND nullif(btrim(t."die_type"), '') IS NOT NULL
    AND (lower(r.label) = lower(left(btrim(regexp_replace(t."die_type", '\s+', ' ', 'g')), 100)) OR upper(r.code) = upper(btrim(t."die_type")) OR r.code = left(btrim(regexp_replace(upper(t."die_type"), '[^A-Z0-9]+', '_', 'g'), '_'), 20));
--> statement-breakpoint
-- Anything not linked (none expected) is kept as typed, in the tool's remark
UPDATE "tools" SET "remark" = left(concat_ws('; ', nullif("remark", ''), 'Die type: ' || btrim("die_type")), 500)
  WHERE "die_type_id" IS NULL AND nullif(btrim("die_type"), '') IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "machines" ADD CONSTRAINT "machines_plate_type_fk" FOREIGN KEY ("tenant_id","plate_type_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "machines_plate_type_id_fk_idx" ON "machines" USING btree ("tenant_id","plate_type_id");
--> statement-breakpoint
CREATE TRIGGER "machines_plate_type_kind" BEFORE INSERT OR UPDATE OF "plate_type_id" ON "machines" FOR EACH ROW EXECUTE FUNCTION "reason_kind_is"('plate_type_id', 'plate_type');
--> statement-breakpoint
ALTER TABLE "machines" DROP COLUMN "plate_type";
--> statement-breakpoint
ALTER TABLE "tools" DROP CONSTRAINT "tools_die_type";
--> statement-breakpoint
ALTER TABLE "tools" DROP COLUMN "die_type";
--> statement-breakpoint
ALTER TABLE "tools" ADD CONSTRAINT "tools_die_type" CHECK ("tools"."die_type_id" is null or "tools"."kind" = 'offset_die');
--> statement-breakpoint
ALTER TABLE "tools" ADD CONSTRAINT "tools_die_type_fk" FOREIGN KEY ("tenant_id","die_type_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "tools_die_type_id_fk_idx" ON "tools" USING btree ("tenant_id","die_type_id");
--> statement-breakpoint
CREATE TRIGGER "tools_die_type_kind" BEFORE INSERT OR UPDATE OF "die_type_id" ON "tools" FOR EACH ROW EXECUTE FUNCTION "reason_kind_is"('die_type_id', 'die_type');
--> statement-breakpoint

-- 3. An employee's role: a link to Master › Reasons › Employee role
INSERT INTO "reasons" ("tenant_id", "kind", "code", "label")
  SELECT t.tenant_id, 'floor_role', s.code, s.label FROM (SELECT DISTINCT "tenant_id" FROM "floor_people") t
  CROSS JOIN (VALUES ('OPERATOR', 'Operator'), ('ASSISTANT', 'Assistant operator'), ('HELPER', 'Helper'), ('SUPERVISOR', 'Supervisor')) AS s(code, label)
  WHERE NOT EXISTS (SELECT 1 FROM "reasons" r WHERE r.tenant_id = t.tenant_id AND r.kind = 'floor_role')
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "reasons" ("tenant_id", "kind", "code", "label", "status")
  SELECT DISTINCT ON (p.tenant_id, upper(btrim(p.role))) p.tenant_id, 'floor_role', left(upper(regexp_replace(btrim(p.role), '[^A-Za-z0-9_-]+', '_', 'g')), 20), initcap(replace(btrim(p.role), '_', ' ')), 0
  FROM "floor_people" p
  WHERE NOT EXISTS (SELECT 1 FROM "reasons" r WHERE r.tenant_id = p.tenant_id AND r.kind = 'floor_role' AND upper(r.code) = left(upper(regexp_replace(btrim(p.role), '[^A-Za-z0-9_-]+', '_', 'g')), 20))
  ORDER BY p.tenant_id, upper(btrim(p.role))
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
ALTER TABLE "floor_people" ADD COLUMN "role_id" uuid;
--> statement-breakpoint
UPDATE "floor_people" p SET "role_id" = r.id FROM "reasons" r
  WHERE r.tenant_id = p.tenant_id AND r.kind = 'floor_role' AND upper(r.code) = left(upper(regexp_replace(btrim(p.role), '[^A-Za-z0-9_-]+', '_', 'g')), 20);
--> statement-breakpoint
ALTER TABLE "floor_people" ALTER COLUMN "role_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "floor_people" ADD CONSTRAINT "floor_people_role_fk" FOREIGN KEY ("tenant_id","role_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "floor_people_role_id_fk_idx" ON "floor_people" USING btree ("tenant_id","role_id");
--> statement-breakpoint
CREATE TRIGGER "floor_people_role_kind" BEFORE INSERT OR UPDATE OF "role_id" ON "floor_people" FOR EACH ROW EXECUTE FUNCTION "reason_kind_is"('role_id', 'floor_role');
--> statement-breakpoint
ALTER TABLE "floor_people" DROP COLUMN "role";
--> statement-breakpoint

-- 5. Rights, as the machine master's
UPDATE "roles" r SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest(r."permissions" || ARRAY(
    SELECT 'machineType_' || substr(x, length('machine_') + 1) FROM unnest(r."permissions") AS x
    WHERE x in ('machine_read', 'machine_create', 'machine_update')
  )) AS p
), "updated_at" = now()
WHERE r."permissions" && ARRAY['machine_read', 'machine_create', 'machine_update']::text[];
