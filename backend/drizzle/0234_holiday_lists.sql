-- Holiday List, as ERPNext (report 2026-12-01 item 22, J4; ERPNext: Holiday List, Holiday, Company › Default Holiday
-- List, Workstation › Holiday List):
--   1. holiday_lists (a name once per company however cased, From Date, To Date, Weekly Off, Total Holidays kept by a
--      trigger, active / inactive) and holidays (Holiday Date inside the list's dates, Description, Weekly Off, line_no)
--   2. companies.default_holiday_list_id, plants.default_holiday_list_id, machines.holiday_list_id: the days off capacity
--      planning skips are the machine's list, else its plant's, else its company's
--   3. plant_holidays moved: one list per plant that had holidays ("<plant> Holidays", from 1 January of the earliest
--      holiday's year to 31 December of the latest's), the plant's default; then plant_holidays is dropped
--   4. Rights holidayList_read / _create / _update to every role that holds the machine master's (machine_read, _create,
--      _update); holidayList_read and _update also to the planners (jobcardgenerate_update), who changed a plant's
--      holidays on Machine Planning

-- 1. The tables
CREATE TABLE "holiday_lists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"holiday_list_name" text NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date NOT NULL,
	"weekly_off" text,
	"total_holidays" integer DEFAULT 0 NOT NULL,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "holiday_lists_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "holiday_lists_name" CHECK ("holiday_lists"."holiday_list_name" = btrim("holiday_lists"."holiday_list_name") and length("holiday_lists"."holiday_list_name") between 1 and 140),
	CONSTRAINT "holiday_lists_dates" CHECK ("holiday_lists"."to_date" >= "holiday_lists"."from_date"),
	CONSTRAINT "holiday_lists_weekly_off" CHECK ("holiday_lists"."weekly_off" is null or "holiday_lists"."weekly_off" in ('Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday')),
	CONSTRAINT "holiday_lists_status" CHECK ("holiday_lists"."status" in (0, 1)),
	CONSTRAINT "holiday_lists_total" CHECK ("holiday_lists"."total_holidays" >= 0)
);
--> statement-breakpoint
ALTER TABLE "holiday_lists" ADD CONSTRAINT "holiday_lists_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "holiday_lists_name_key" ON "holiday_lists" USING btree ("tenant_id",lower("holiday_list_name"));
--> statement-breakpoint
CREATE TRIGGER "holiday_lists_updated_at" BEFORE UPDATE ON "holiday_lists" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "holiday_lists" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "holiday_lists" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "holiday_lists" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE TABLE "holidays" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"holiday_list_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"holiday_date" date NOT NULL,
	"description" text NOT NULL,
	"weekly_off" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "holidays_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "holidays_line_no_positive" CHECK ("holidays"."line_no" > 0),
	CONSTRAINT "holidays_description" CHECK (length(btrim("holidays"."description")) between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "holidays" ADD CONSTRAINT "holidays_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "holidays" ADD CONSTRAINT "holidays_list_fk" FOREIGN KEY ("tenant_id","holiday_list_id") REFERENCES "public"."holiday_lists"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "holidays_holiday_list_id_fk_idx" ON "holidays" USING btree ("tenant_id","holiday_list_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "holidays_day" ON "holidays" USING btree ("holiday_list_id","holiday_date");
--> statement-breakpoint
CREATE UNIQUE INDEX "holidays_line_no" ON "holidays" USING btree ("holiday_list_id","line_no");
--> statement-breakpoint
CREATE TRIGGER "holidays_line_no" BEFORE INSERT ON "holidays" FOR EACH ROW EXECUTE FUNCTION "next_line_no"('holiday_list_id');
--> statement-breakpoint
ALTER TABLE "holidays" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "holidays" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "holidays" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- A holiday lies between its list's From Date and To Date (ERPNext: "Holiday … is not between From Date and To Date")
CREATE FUNCTION "holiday_in_its_list"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  f date;
  t date;
  n text;
BEGIN
  SELECT l.from_date, l.to_date, l.holiday_list_name INTO f, t, n FROM public.holiday_lists l WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW.holiday_list_id;
  IF f IS NOT NULL AND (NEW.holiday_date < f OR NEW.holiday_date > t) THEN
    RAISE EXCEPTION 'Holiday % is not between the From Date % and the To Date % of %', NEW.holiday_date, f, t, n USING ERRCODE = 'check_violation', TABLE = 'holidays';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "holidays_in_list" BEFORE INSERT OR UPDATE OF "holiday_date", "holiday_list_id" ON "holidays" FOR EACH ROW EXECUTE FUNCTION "holiday_in_its_list"();
--> statement-breakpoint
-- A list's dates can't move past one of its holidays
CREATE FUNCTION "holiday_list_dates_hold"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  d date;
BEGIN
  SELECT min(h.holiday_date) INTO d FROM public.holidays h
    WHERE h.tenant_id = NEW.tenant_id AND h.holiday_list_id = NEW.id AND (h.holiday_date < NEW.from_date OR h.holiday_date > NEW.to_date);
  IF d IS NOT NULL THEN
    RAISE EXCEPTION 'Holiday % of % would not be between the From Date % and the To Date %: take it off first', d, NEW.holiday_list_name, NEW.from_date, NEW.to_date USING ERRCODE = 'check_violation', TABLE = 'holiday_lists';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "holiday_lists_dates_hold" BEFORE UPDATE OF "from_date", "to_date" ON "holiday_lists" FOR EACH ROW EXECUTE FUNCTION "holiday_list_dates_hold"();
--> statement-breakpoint
-- Total Holidays follows the rows (ERPNext sets it on save)
CREATE FUNCTION "holiday_list_total"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    UPDATE public.holiday_lists l SET total_holidays = (SELECT count(*) FROM public.holidays h WHERE h.tenant_id = l.tenant_id AND h.holiday_list_id = l.id)
      WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW.holiday_list_id;
  END IF;
  IF TG_OP IN ('DELETE', 'UPDATE') THEN
    UPDATE public.holiday_lists l SET total_holidays = (SELECT count(*) FROM public.holidays h WHERE h.tenant_id = l.tenant_id AND h.holiday_list_id = l.id)
      WHERE l.tenant_id = OLD.tenant_id AND l.id = OLD.holiday_list_id;
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "holidays_total" AFTER INSERT OR DELETE OR UPDATE OF "holiday_list_id" ON "holidays" FOR EACH ROW EXECUTE FUNCTION "holiday_list_total"();
--> statement-breakpoint

-- 2. Who names a list
ALTER TABLE "companies" ADD COLUMN "default_holiday_list_id" uuid;
--> statement-breakpoint
ALTER TABLE "companies" ADD CONSTRAINT "companies_default_holiday_list_fk" FOREIGN KEY ("tenant_id","default_holiday_list_id") REFERENCES "public"."holiday_lists"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "companies_default_holiday_list_id_fk_idx" ON "companies" USING btree ("tenant_id","default_holiday_list_id");
--> statement-breakpoint
ALTER TABLE "plants" ADD COLUMN "default_holiday_list_id" uuid;
--> statement-breakpoint
ALTER TABLE "plants" ADD CONSTRAINT "plants_default_holiday_list_fk" FOREIGN KEY ("tenant_id","default_holiday_list_id") REFERENCES "public"."holiday_lists"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "plants_default_holiday_list_id_fk_idx" ON "plants" USING btree ("tenant_id","default_holiday_list_id");
--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "holiday_list_id" uuid;
--> statement-breakpoint
ALTER TABLE "machines" ADD CONSTRAINT "machines_holiday_list_fk" FOREIGN KEY ("tenant_id","holiday_list_id") REFERENCES "public"."holiday_lists"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "machines_holiday_list_id_fk_idx" ON "machines" USING btree ("tenant_id","holiday_list_id");
--> statement-breakpoint

-- 3. plant_holidays → one Holiday List per plant (a name two plants would share takes the plant's code too)
CREATE TEMP TABLE "plant_lists_0234" AS
  SELECT gen_random_uuid() AS list_id, x.tenant_id, x.plant_id,
    CASE WHEN x.rn = 1 AND NOT EXISTS (SELECT 1 FROM "holiday_lists" l WHERE l.tenant_id = x.tenant_id AND lower(l.holiday_list_name) = lower(x.base))
      THEN x.base ELSE x.base || ' (' || left(x.code, 25) || ')' END AS name,
    date_trunc('year', x.lo)::date AS from_date, (date_trunc('year', x.hi) + interval '1 year - 1 day')::date AS to_date
  FROM (
    SELECT h.tenant_id, h.plant_id, p.code, min(h.day) AS lo, max(h.day) AS hi,
      coalesce(nullif(left(btrim(regexp_replace(p.name, '\s+', ' ', 'g')), 100), ''), p.code) || ' Holidays' AS base,
      row_number() OVER (PARTITION BY h.tenant_id, lower(coalesce(nullif(left(btrim(regexp_replace(p.name, '\s+', ' ', 'g')), 100), ''), p.code) || ' Holidays') ORDER BY p.code) AS rn
    FROM "plant_holidays" h JOIN "plants" p ON p.tenant_id = h.tenant_id AND p.id = h.plant_id
    GROUP BY h.tenant_id, h.plant_id, p.code, p.name
  ) x;
--> statement-breakpoint
INSERT INTO "holiday_lists" ("id", "tenant_id", "holiday_list_name", "from_date", "to_date")
  SELECT list_id, tenant_id, name, from_date, to_date FROM "plant_lists_0234";
--> statement-breakpoint
INSERT INTO "holidays" ("tenant_id", "holiday_list_id", "line_no", "holiday_date", "description", "weekly_off", "created_at")
  SELECT h.tenant_id, pl.list_id, row_number() OVER (PARTITION BY pl.list_id ORDER BY h.day), h.day,
    coalesce(nullif(left(btrim(h.name), 200), ''), 'Holiday'), false, h.created_at
  FROM "plant_holidays" h JOIN "plant_lists_0234" pl ON pl.tenant_id = h.tenant_id AND pl.plant_id = h.plant_id;
--> statement-breakpoint
UPDATE "plants" p SET "default_holiday_list_id" = pl.list_id FROM "plant_lists_0234" pl
  WHERE p.tenant_id = pl.tenant_id AND p.id = pl.plant_id AND p.default_holiday_list_id IS NULL;
--> statement-breakpoint
DROP TABLE "plant_lists_0234";
--> statement-breakpoint
DROP TABLE "plant_holidays";
--> statement-breakpoint

-- 4. Rights, as the machine master's; the planners read and edit them
UPDATE "roles" r SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest(r."permissions" || ARRAY(
    SELECT 'holidayList_' || substr(x, length('machine_') + 1) FROM unnest(r."permissions") AS x
    WHERE x in ('machine_read', 'machine_create', 'machine_update')
  ) || CASE WHEN 'jobcardgenerate_update' = ANY(r."permissions") THEN ARRAY['holidayList_read', 'holidayList_update']::text[] ELSE ARRAY[]::text[] END) AS p
), "updated_at" = now()
WHERE r."permissions" && ARRAY['machine_read', 'machine_create', 'machine_update', 'jobcardgenerate_update']::text[];
