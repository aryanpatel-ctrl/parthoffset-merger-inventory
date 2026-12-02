-- The dispatch's delivery challan number from a number series (report 2026-12-01 item 16; GST: a delivery challan is
-- numbered from a series per financial year). The series is DCH (Number Series screen), default {YY-YY}/D/{#####}:
-- 26-27/D/00204, the way the factory types it today. A challan typed by hand still goes (setting
-- dispatch.challan_number_typed, default true); none typed, the dispatch takes the next number of the series when it
-- is dispatched, so a draft may wait without one (a dropped draft uses no number).
--   Backfill: nothing changes on the dispatches; the series' counter starts after the highest number of that shape
--   already typed in each company and financial year (26-27/D/00204 typed: the series gives 26-27/D/00205 next).
ALTER TABLE "dispatches" ALTER COLUMN "challan_no" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "dispatches" ADD COLUMN IF NOT EXISTS "challan_from_series" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "dispatches" ADD CONSTRAINT "dispatches_challan_when_dispatched" CHECK ("dispatched_at" IS NULL OR "challan_no" IS NOT NULL);
--> statement-breakpoint
ALTER TABLE "dispatches" ADD CONSTRAINT "dispatches_challan_series_numbered" CHECK (NOT "challan_from_series" OR "challan_no" IS NOT NULL);
--> statement-breakpoint
INSERT INTO "number_range_counters" ("tenant_id", "doc_type", "company_id", "period_key", "next_value")
SELECT d.tenant_id, 'DCH', d.company_id, 'FY' || (2000 + substring(d.challan_no from '^(\d{2})-')::int), max(substring(d.challan_no from '/D/(\d+)$')::bigint) + 1
FROM "dispatches" d
WHERE d.challan_no ~ '^\d{2}-\d{2}/D/\d{1,12}$'
  AND (substring(d.challan_no from '^(\d{2})-')::int + 1) % 100 = substring(d.challan_no from '^\d{2}-(\d{2})/')::int
GROUP BY d.tenant_id, d.company_id, substring(d.challan_no from '^(\d{2})-')
ON CONFLICT ("tenant_id", "doc_type", "company_id", "period_key") DO UPDATE SET "next_value" = greatest(number_range_counters.next_value, excluded.next_value);
