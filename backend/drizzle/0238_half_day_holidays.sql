-- Half-day holidays, as ERPNext (Holiday › Is Half Day; Holiday List › Is Half Day for the weekly offs it adds; Total
-- Holidays counts a half day as 0.5, ERPNext's update_total_holidays). Capacity planning keeps a half day off whole:
-- ERPNext's Workstation skips every date of its Holiday List (get_holidays), half day or not (BUILD-PLAN Phase 6)
ALTER TABLE "holidays" ADD COLUMN "is_half_day" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "holiday_lists" ADD COLUMN "is_half_day" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "holiday_lists" DROP CONSTRAINT "holiday_lists_total";
--> statement-breakpoint
ALTER TABLE "holiday_lists" ALTER COLUMN "total_holidays" DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE "holiday_lists" ALTER COLUMN "total_holidays" TYPE numeric(7, 1) USING "total_holidays"::numeric(7, 1);
--> statement-breakpoint
ALTER TABLE "holiday_lists" ALTER COLUMN "total_holidays" SET DEFAULT 0;
--> statement-breakpoint
ALTER TABLE "holiday_lists" ADD CONSTRAINT "holiday_lists_total" CHECK ("holiday_lists"."total_holidays" >= 0);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "holiday_list_total"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    UPDATE public.holiday_lists l SET total_holidays = (SELECT coalesce(sum(CASE WHEN h.is_half_day THEN 0.5 ELSE 1 END), 0) FROM public.holidays h WHERE h.tenant_id = l.tenant_id AND h.holiday_list_id = l.id)
      WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW.holiday_list_id;
  END IF;
  IF TG_OP IN ('DELETE', 'UPDATE') THEN
    UPDATE public.holiday_lists l SET total_holidays = (SELECT coalesce(sum(CASE WHEN h.is_half_day THEN 0.5 ELSE 1 END), 0) FROM public.holidays h WHERE h.tenant_id = l.tenant_id AND h.holiday_list_id = l.id)
      WHERE l.tenant_id = OLD.tenant_id AND l.id = OLD.holiday_list_id;
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
DROP TRIGGER "holidays_total" ON "holidays";
--> statement-breakpoint
CREATE TRIGGER "holidays_total" AFTER INSERT OR DELETE OR UPDATE OF "holiday_list_id", "is_half_day" ON "holidays" FOR EACH ROW EXECUTE FUNCTION "holiday_list_total"();
