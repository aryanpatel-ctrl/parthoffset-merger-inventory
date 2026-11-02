ALTER TABLE "job_cards" ADD COLUMN "machine_id" uuid;--> statement-breakpoint
ALTER TABLE "job_sheets" ADD COLUMN "machine_id" uuid;--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "plant_id" uuid;--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "speed_per_hour" integer;--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "speed_unit" text DEFAULT 'sheets' NOT NULL;--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "make_ready_minutes" numeric(8, 2);--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "change_over_minutes" numeric(8, 2);--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "cost_per_hour" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "min_sheet_length_in" numeric(8, 2);--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "min_sheet_width_in" numeric(8, 2);--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "max_sheet_length_in" numeric(8, 2);--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "max_sheet_width_in" numeric(8, 2);--> statement-breakpoint
-- Machines become work centres (owner 2026-11-02). Row-level security is relaxed for this block only (the owner
-- reads every tenant's rows), then forced again.
ALTER TABLE "machines" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "plants" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "companies" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_sheets" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_cards" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Every machine in its tenant's main plant: the first active plant of the first active company, by code (core/org
-- mainPlant); a tenant without one active takes its first plant
UPDATE "machines" m SET "plant_id" = coalesce(
  (SELECT p."id" FROM "plants" p JOIN "companies" c ON c."id" = p."company_id"
    WHERE p."tenant_id" = m."tenant_id" AND p."status" = 1 AND c."status" = 1 ORDER BY c."code", p."code" LIMIT 1),
  (SELECT p."id" FROM "plants" p WHERE p."tenant_id" = m."tenant_id" ORDER BY p."code" LIMIT 1));--> statement-breakpoint
ALTER TABLE "machines" ALTER COLUMN "plant_id" SET NOT NULL;--> statement-breakpoint
-- The figures kept as text (extra details) that are plain numbers become the new columns and leave the extra
-- details; anything else stays there as typed
UPDATE "machines" SET "speed_per_hour" = trim("extra_details"->>'speed')::int, "extra_details" = "extra_details" - 'speed'
  WHERE "extra_details"->>'speed' ~ '^\s*[0-9]{1,6}\s*$' AND trim("extra_details"->>'speed')::int BETWEEN 1 AND 100000;--> statement-breakpoint
UPDATE "machines" SET "make_ready_minutes" = trim("extra_details"->>'make-ready time')::numeric, "extra_details" = "extra_details" - 'make-ready time'
  WHERE "extra_details"->>'make-ready time' ~ '^\s*[0-9]{1,4}(\.[0-9]{1,2})?\s*$' AND trim("extra_details"->>'make-ready time')::numeric <= 1440;--> statement-breakpoint
UPDATE "machines" SET "change_over_minutes" = trim("extra_details"->>'job change-over time')::numeric, "extra_details" = "extra_details" - 'job change-over time'
  WHERE "extra_details"->>'job change-over time' ~ '^\s*[0-9]{1,4}(\.[0-9]{1,2})?\s*$' AND trim("extra_details"->>'job change-over time')::numeric <= 1440;--> statement-breakpoint
UPDATE "machines" SET "cost_per_hour" = trim("extra_details"->>'cost per hour')::numeric, "extra_details" = "extra_details" - 'cost per hour'
  WHERE "extra_details"->>'cost per hour' ~ '^\s*[0-9]{1,9}(\.[0-9]{1,2})?\s*$';--> statement-breakpoint
-- The sheet sizes move together, only when each one given is a number above 0 and at most 200 inches and the smallest
-- is not above the largest
WITH s AS (
  SELECT "id",
    nullif(trim("extra_details"->>'minimum sheet length'), '') AS minl, nullif(trim("extra_details"->>'minimum sheet width'), '') AS minw,
    nullif(trim("extra_details"->>'maximum sheet length'), '') AS maxl, nullif(trim("extra_details"->>'maximum sheet width'), '') AS maxw
  FROM "machines"
), ok AS (
  SELECT * FROM s
  WHERE coalesce(minl, minw, maxl, maxw) IS NOT NULL
    AND coalesce(minl ~ '^[0-9]{1,3}(\.[0-9]{1,2})?$' AND minl::numeric > 0 AND minl::numeric <= 200, true)
    AND coalesce(minw ~ '^[0-9]{1,3}(\.[0-9]{1,2})?$' AND minw::numeric > 0 AND minw::numeric <= 200, true)
    AND coalesce(maxl ~ '^[0-9]{1,3}(\.[0-9]{1,2})?$' AND maxl::numeric > 0 AND maxl::numeric <= 200, true)
    AND coalesce(maxw ~ '^[0-9]{1,3}(\.[0-9]{1,2})?$' AND maxw::numeric > 0 AND maxw::numeric <= 200, true)
)
UPDATE "machines" m SET "min_sheet_length_in" = ok.minl::numeric, "min_sheet_width_in" = ok.minw::numeric,
  "max_sheet_length_in" = ok.maxl::numeric, "max_sheet_width_in" = ok.maxw::numeric,
  "extra_details" = m."extra_details" - 'minimum sheet length' - 'minimum sheet width' - 'maximum sheet length' - 'maximum sheet width'
FROM ok WHERE ok."id" = m."id"
  AND coalesce(ok.minl::numeric <= ok.maxl::numeric, true) AND coalesce(ok.minw::numeric <= ok.maxw::numeric, true);--> statement-breakpoint
UPDATE "machines" SET "extra_details" = NULL WHERE "extra_details" = '{}'::jsonb;--> statement-breakpoint
-- A pasting (folder-gluer) machine runs boxes: its speed is pieces per hour (the current form's type: "Pesting Machine")
UPDATE "machines" SET "speed_unit" = 'pieces' WHERE "machine_type" ~* '(past|pest|fold|glu)';--> statement-breakpoint
-- Job Sheets and Job Cards linked to the machine their text names (its name or code, spaces and case aside) in their
-- plant, when exactly one machine is called that; the text stays as it was
UPDATE "job_sheets" s SET "machine_id" = m."id" FROM "machines" m
  WHERE m."tenant_id" = s."tenant_id" AND m."plant_id" = s."plant_id" AND nullif(trim(s."machine_name"), '') IS NOT NULL
    AND (lower(trim(m."name")) = lower(trim(s."machine_name")) OR lower(m."code") = lower(trim(s."machine_name")))
    AND (SELECT count(*) FROM "machines" x WHERE x."tenant_id" = s."tenant_id" AND x."plant_id" = s."plant_id"
      AND (lower(trim(x."name")) = lower(trim(s."machine_name")) OR lower(x."code") = lower(trim(s."machine_name")))) = 1;--> statement-breakpoint
UPDATE "job_cards" c SET "machine_id" = m."id" FROM "machines" m
  WHERE m."tenant_id" = c."tenant_id" AND m."plant_id" = c."plant_id" AND nullif(trim(c."machine_name"), '') IS NOT NULL
    AND (lower(trim(m."name")) = lower(trim(c."machine_name")) OR lower(m."code") = lower(trim(c."machine_name")))
    AND (SELECT count(*) FROM "machines" x WHERE x."tenant_id" = c."tenant_id" AND x."plant_id" = c."plant_id"
      AND (lower(trim(x."name")) = lower(trim(c."machine_name")) OR lower(x."code") = lower(trim(c."machine_name")))) = 1;--> statement-breakpoint
ALTER TABLE "machines" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "plants" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "companies" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_sheets" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_cards" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_cards" ADD CONSTRAINT "job_cards_machine_fk" FOREIGN KEY ("tenant_id","machine_id") REFERENCES "public"."machines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_sheets" ADD CONSTRAINT "job_sheets_machine_fk" FOREIGN KEY ("tenant_id","machine_id") REFERENCES "public"."machines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "machines" ADD CONSTRAINT "machines_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "machines_plant" ON "machines" USING btree ("tenant_id","plant_id");--> statement-breakpoint
ALTER TABLE "machines" ADD CONSTRAINT "machines_speed" CHECK (("machines"."speed_per_hour" is null or "machines"."speed_per_hour" > 0) and "machines"."speed_unit" in ('sheets', 'pieces'));--> statement-breakpoint
ALTER TABLE "machines" ADD CONSTRAINT "machines_minutes" CHECK (coalesce("machines"."make_ready_minutes", 0) >= 0 and coalesce("machines"."change_over_minutes", 0) >= 0);--> statement-breakpoint
ALTER TABLE "machines" ADD CONSTRAINT "machines_cost" CHECK (coalesce("machines"."cost_per_hour", 0) >= 0);--> statement-breakpoint
ALTER TABLE "machines" ADD CONSTRAINT "machines_sheet_size" CHECK (coalesce("machines"."min_sheet_length_in", 1) > 0 and coalesce("machines"."min_sheet_width_in", 1) > 0 and coalesce("machines"."max_sheet_length_in", 1) > 0 and coalesce("machines"."max_sheet_width_in", 1) > 0
    and coalesce("machines"."min_sheet_length_in" <= "machines"."max_sheet_length_in", true) and coalesce("machines"."min_sheet_width_in" <= "machines"."max_sheet_width_in", true));