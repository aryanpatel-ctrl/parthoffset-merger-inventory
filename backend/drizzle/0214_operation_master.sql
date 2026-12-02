-- One Operation master (report 2026-12-01 item 10; ERPNext: Operation). The 16 built-in operations lived only in code
-- (masters/domain/operations OPERATION_KINDS), the factory's own were operation_types rows, a built-in one's own name
-- and place on the list were in operation_requirements, and every column that keeps an operation's code (routing steps,
-- Operation Cards, plan steps, QC check lists, standards, demand and Job Card material lines) had no foreign key. Now:
--   1. operation_types is THE master: every company has a row per built-in operation (is_builtin), carrying the
--      factory's name for it (label) and whether it is on the list (status; the five the flow can't do without stay
--      active: a check). What a built-in one does (its stage, units, tools, what asks it) stays in code by its code.
--      operation_requirements stays the per-operation settings (needs, in-process check, press, rework), now a child of
--      the master (FK); its label and active columns move to the master and go
--   2. A code a document kept that the master lacks (none on dev) is added inactive, so nothing is lost
--   3. Every column that keeps an operation's code links the master: (tenant_id, operation) → operation_types
--      (tenant_id, code); the three code lists (a machine's operations, a QC parameter's operations, a SOB's other
--      processes) are checked by a trigger like ids_exist (0204)
--   4. A new company gets the built-in rows as it is made (a trigger on tenants, as 0196's units)
-- As ERPNext's Operation: its name, its description (new), its Default Workstation (the plant's standard routing step's
-- work centre, the Process Master's "Default Workstation": per plant, so it stays there)

-- 1. The master holds the built-in ones too
ALTER TABLE "operation_types" ADD COLUMN "is_builtin" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- ERPNext Operation's description (the factory's words on how it is done)
ALTER TABLE "operation_types" ADD COLUMN "description" text;
--> statement-breakpoint
ALTER TABLE "operation_types" ADD CONSTRAINT "operation_types_description" CHECK ("operation_types"."description" is null or length("operation_types"."description") <= 1000);
--> statement-breakpoint
ALTER TABLE "operation_types" DROP CONSTRAINT "operation_types_stage";
--> statement-breakpoint
ALTER TABLE "operation_types" DROP CONSTRAINT "operation_types_code_form";
--> statement-breakpoint
-- The platform's built-in operations, in the floor's order (code, name, stage, per side, takes a typed material)
CREATE FUNCTION "built_in_operations"() RETURNS TABLE ("code" text, "label" text, "stage" text, "per_side" boolean, "uses_material" boolean, "seq" integer)
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT * FROM (VALUES
    ('sheeting', 'Sheeting', 'cut', false, false, 1),
    ('printing', 'Printing', 'sheet', true, false, 2),
    ('coating', 'Coating', 'sheet', true, true, 3),
    ('gang_separation', 'Gang separation', 'sheet', false, false, 4),
    ('lamination', 'Lamination', 'sheet', true, true, 5),
    ('foil', 'Foil stamping', 'sheet', true, true, 6),
    ('spot_uv', 'Spot UV', 'sheet', true, false, 7),
    ('emboss', 'Emboss', 'sheet', false, false, 8),
    ('die_cut', 'Die-cut', 'convert', false, false, 9),
    ('die_cut_emboss', 'Die-cut with emboss', 'convert', false, false, 10),
    ('guillotine', 'Guillotine cutting', 'convert', false, false, 11),
    ('stripping', 'Stripping', 'piece', false, false, 12),
    ('pasting', 'Pasting', 'piece', false, true, 13),
    ('folding', 'Folding', 'piece', false, false, 14),
    ('binding', 'Binding', 'piece', false, false, 15),
    ('packing', 'Packing', 'pack', false, false, 16)
  ) AS b("code", "label", "stage", "per_side", "uses_material", "seq")
$$;
--> statement-breakpoint
-- Each company's built-in rows: the factory's name and list place from operation_requirements (owner 2026-11-26), the
-- platform's otherwise. A name a company's own process already has (none can: the Process Master refuses it) is marked
INSERT INTO "operation_types" ("tenant_id", "code", "label", "stage", "per_side", "uses_material", "status", "is_builtin")
  SELECT t.id, b.code,
    CASE WHEN EXISTS (SELECT 1 FROM "operation_types" o WHERE o.tenant_id = t.id AND lower(o.label) = lower(coalesce(nullif(btrim(r.label), ''), b.label)))
      THEN coalesce(nullif(btrim(r.label), ''), b.label) || ' (built in)' ELSE coalesce(nullif(btrim(r.label), ''), b.label) END,
    b.stage, b.per_side,
    CASE WHEN r.id IS NULL THEN b.uses_material
      ELSE EXISTS (SELECT 1 FROM unnest(r.material_types) m WHERE NOT (m = 'paper' OR (m = 'ink' AND b.code = 'printing'))) END,
    CASE WHEN r.active = false AND b.code NOT IN ('sheeting', 'printing', 'die_cut', 'gang_separation', 'packing') THEN 0 ELSE 1 END,
    true
  FROM "tenants" t CROSS JOIN built_in_operations() b
  LEFT JOIN "operation_requirements" r ON r.tenant_id = t.id AND r.code = b.code
  ORDER BY t.id, b.seq
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- A built-in code is a built-in row and only that; the factory's own run on the sheet or the pieces (as before)
ALTER TABLE "operation_types" ADD CONSTRAINT "operation_types_code_form" CHECK ("operation_types"."code" ~ '^[a-z][a-z0-9_]{1,40}$'
  and "operation_types"."is_builtin" = ("operation_types"."code" = any(array['sheeting', 'printing', 'coating', 'gang_separation', 'lamination', 'foil', 'spot_uv', 'emboss', 'die_cut', 'die_cut_emboss', 'guillotine', 'stripping', 'pasting', 'folding', 'binding', 'packing']::text[])));
--> statement-breakpoint
ALTER TABLE "operation_types" ADD CONSTRAINT "operation_types_stage" CHECK ("operation_types"."stage" in ('cut', 'sheet', 'convert', 'piece', 'pack')
  and ("operation_types"."is_builtin" or "operation_types"."stage" in ('sheet', 'piece'))
  and ("operation_types"."stage" = 'sheet' or not "operation_types"."per_side"));
--> statement-breakpoint
-- The ones the job flow can't do without stay on the list (masters/domain/operations ALWAYS_ON)
ALTER TABLE "operation_types" ADD CONSTRAINT "operation_types_always_on" CHECK ("operation_types"."status" = 1
  or not ("operation_types"."code" = any(array['sheeting', 'printing', 'die_cut', 'gang_separation', 'packing']::text[])));
--> statement-breakpoint

-- 2. A code kept somewhere that the master lacks: added inactive (a piece's operation, named from its code), listed
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT DISTINCT u.tenant_id, u.code FROM (
      SELECT tenant_id, operation AS code FROM "operation_cards"
      UNION SELECT tenant_id, operation FROM "routing_steps"
      UNION SELECT tenant_id, operation FROM "job_card_plan_steps"
      UNION SELECT tenant_id, operation FROM "qc_check_lists" WHERE operation IS NOT NULL
      UNION SELECT tenant_id, operation FROM "operation_standards"
      UNION SELECT tenant_id, operation FROM "job_material_demand_lines" WHERE operation IS NOT NULL
      UNION SELECT tenant_id, operation FROM "job_card_materials" WHERE operation IS NOT NULL
      UNION SELECT tenant_id, code FROM "operation_requirements"
      UNION SELECT tenant_id, unnest(operation_kinds) FROM "machines"
      UNION SELECT tenant_id, unnest(when_operations) FROM "qc_check_list_parameters"
      UNION SELECT tenant_id, unnest(other_operations) FROM "sales_order_bookings"
    ) u
    WHERE NOT EXISTS (SELECT 1 FROM "operation_types" o WHERE o.tenant_id = u.tenant_id AND o.code = u.code)
    ORDER BY 1, 2
  LOOP
    INSERT INTO "operation_types" ("tenant_id", "code", "label", "stage", "status")
      VALUES (r.tenant_id, r.code,
        CASE WHEN EXISTS (SELECT 1 FROM "operation_types" o WHERE o.tenant_id = r.tenant_id AND lower(o.label) = lower(initcap(replace(r.code, '_', ' '))))
          THEN r.code ELSE initcap(replace(r.code, '_', ' ')) END,
        'piece', 0);
    RAISE NOTICE '0214: operation "%" kept on documents but not in the master: added inactive', r.code;
  END LOOP;
END $$;
--> statement-breakpoint

-- 1 (on). A built-in one's name and list place now live on the master
ALTER TABLE "operation_requirements" DROP COLUMN "label";
--> statement-breakpoint
ALTER TABLE "operation_requirements" DROP COLUMN "active";
--> statement-breakpoint

-- 3. The links (each with its index, tenant first)
ALTER TABLE "operation_requirements" ADD CONSTRAINT "operation_requirements_operation_fk" FOREIGN KEY ("tenant_id","code") REFERENCES "public"."operation_types"("tenant_id","code") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "operation_cards_operation_fk_idx" ON "operation_cards" USING btree ("tenant_id","operation");
--> statement-breakpoint
ALTER TABLE "operation_cards" ADD CONSTRAINT "operation_cards_operation_fk" FOREIGN KEY ("tenant_id","operation") REFERENCES "public"."operation_types"("tenant_id","code") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "routing_steps_operation_fk_idx" ON "routing_steps" USING btree ("tenant_id","operation");
--> statement-breakpoint
ALTER TABLE "routing_steps" ADD CONSTRAINT "routing_steps_operation_fk" FOREIGN KEY ("tenant_id","operation") REFERENCES "public"."operation_types"("tenant_id","code") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "job_card_plan_steps_operation_fk_idx" ON "job_card_plan_steps" USING btree ("tenant_id","operation");
--> statement-breakpoint
ALTER TABLE "job_card_plan_steps" ADD CONSTRAINT "job_card_plan_steps_operation_fk" FOREIGN KEY ("tenant_id","operation") REFERENCES "public"."operation_types"("tenant_id","code") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "qc_check_lists_operation_fk_idx" ON "qc_check_lists" USING btree ("tenant_id","operation");
--> statement-breakpoint
ALTER TABLE "qc_check_lists" ADD CONSTRAINT "qc_check_lists_operation_fk" FOREIGN KEY ("tenant_id","operation") REFERENCES "public"."operation_types"("tenant_id","code") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "operation_standards_operation_fk_idx" ON "operation_standards" USING btree ("tenant_id","operation");
--> statement-breakpoint
ALTER TABLE "operation_standards" ADD CONSTRAINT "operation_standards_operation_fk" FOREIGN KEY ("tenant_id","operation") REFERENCES "public"."operation_types"("tenant_id","code") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "job_material_demand_lines_operation_fk_idx" ON "job_material_demand_lines" USING btree ("tenant_id","operation");
--> statement-breakpoint
ALTER TABLE "job_material_demand_lines" ADD CONSTRAINT "job_material_demand_lines_operation_fk" FOREIGN KEY ("tenant_id","operation") REFERENCES "public"."operation_types"("tenant_id","code") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "job_card_materials_operation_fk_idx" ON "job_card_materials" USING btree ("tenant_id","operation");
--> statement-breakpoint
ALTER TABLE "job_card_materials" ADD CONSTRAINT "job_card_materials_operation_fk" FOREIGN KEY ("tenant_id","operation") REFERENCES "public"."operation_types"("tenant_id","code") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- The code lists: each code a list adds must be an operation of the company (an old list keeps what it had)
CREATE FUNCTION "operation_codes_exist"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  col text := TG_ARGV[0];
  codes text[];
  old_codes text[];
  missing text;
BEGIN
  EXECUTE format('SELECT ($1).%I', col) USING NEW INTO codes;
  IF codes IS NULL OR cardinality(codes) = 0 THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' THEN
    EXECUTE format('SELECT ($1).%I', col) USING OLD INTO old_codes;
    SELECT array(SELECT x FROM unnest(codes) x WHERE NOT (x = ANY (coalesce(old_codes, '{}')))) INTO codes;
    IF cardinality(codes) = 0 THEN RETURN NEW; END IF;
  END IF;
  SELECT x INTO missing FROM unnest(codes) x
    WHERE NOT EXISTS (SELECT 1 FROM public.operation_types o WHERE o.tenant_id = NEW.tenant_id AND o.code = x) LIMIT 1;
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION '%.%: % is not an operation of this company (Master › Process Master)', TG_TABLE_NAME, col, missing
      USING ERRCODE = 'foreign_key_violation', TABLE = TG_TABLE_NAME, COLUMN = col;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "operation_codes_exist"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "machines_operation_kinds_exist" BEFORE INSERT OR UPDATE OF "operation_kinds" ON "machines" FOR EACH ROW EXECUTE FUNCTION "operation_codes_exist"('operation_kinds');
--> statement-breakpoint
CREATE TRIGGER "qc_check_list_parameters_when_operations_exist" BEFORE INSERT OR UPDATE OF "when_operations" ON "qc_check_list_parameters" FOR EACH ROW EXECUTE FUNCTION "operation_codes_exist"('when_operations');
--> statement-breakpoint
CREATE TRIGGER "sales_order_bookings_other_operations_exist" BEFORE INSERT OR UPDATE OF "other_operations" ON "sales_order_bookings" FOR EACH ROW EXECUTE FUNCTION "operation_codes_exist"('other_operations');
--> statement-breakpoint

-- 4. A new company gets the built-in operations as it is made (acting as the company, then as before)
CREATE FUNCTION "tenant_built_in_operations"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  was text := current_setting('app.tenant_id', true);
BEGIN
  PERFORM set_config('app.tenant_id', NEW.id::text, true);
  INSERT INTO "public"."operation_types" ("tenant_id", "code", "label", "stage", "per_side", "uses_material", "is_builtin")
    SELECT NEW.id, b.code, b.label, b.stage, b.per_side, b.uses_material, true FROM public.built_in_operations() b ORDER BY b.seq
    ON CONFLICT DO NOTHING;
  PERFORM set_config('app.tenant_id', coalesce(was, ''), true);
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "tenants_built_in_operations" AFTER INSERT ON "tenants" FOR EACH ROW EXECUTE FUNCTION "tenant_built_in_operations"();
