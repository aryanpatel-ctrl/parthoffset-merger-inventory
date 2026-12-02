-- Owner 2026-12-02: no gang jobs (0275). Gang separation parted a ganged sheet into its products; with one product a
-- Job Sheet nothing asks it, so it no longer stays on the Process Master's list: off for every company (jobs that have
-- it keep it), and a new company gets it off
ALTER TABLE "operation_types" DROP CONSTRAINT "operation_types_always_on";
--> statement-breakpoint
ALTER TABLE "operation_types" ADD CONSTRAINT "operation_types_always_on" CHECK ("operation_types"."status" = 1
  or not ("operation_types"."code" = any(array['sheeting', 'printing', 'die_cut', 'packing']::text[])));
--> statement-breakpoint
UPDATE "operation_types" SET "status" = 0, "updated_at" = now() WHERE "code" = 'gang_separation' AND "is_builtin" AND "status" = 1;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "tenant_built_in_operations"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  was text := current_setting('app.tenant_id', true);
BEGIN
  PERFORM set_config('app.tenant_id', NEW.id::text, true);
  INSERT INTO "public"."operation_types" ("tenant_id", "code", "label", "stage", "per_side", "uses_material", "status", "is_builtin")
    SELECT NEW.id, b.code, b.label, b.stage, b.per_side, b.uses_material, CASE WHEN b.code = 'gang_separation' THEN 0 ELSE 1 END, true
    FROM public.built_in_operations() b ORDER BY b.seq
    ON CONFLICT DO NOTHING;
  PERFORM set_config('app.tenant_id', coalesce(was, ''), true);
  RETURN NULL;
END
$$;
