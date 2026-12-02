-- Production Plan side on the Job Sheet (ERPNext comparison 2026-12-01, production planning Phase 3, A-WP2): the plan's
-- Posting Date (ERPNext: Production Plan › Posting Date, required, default Today). A sheet made before keeps the day it
-- was made on in its company's time zone; a new one gets today there from the app (the column default is only the
-- safety net). The plan status, totals and connections are worked out on read: nothing else is stored.
ALTER TABLE "job_sheets" ADD COLUMN IF NOT EXISTS "posting_date" date;
--> statement-breakpoint
UPDATE "job_sheets" s SET "posting_date" = (s."created_at" AT TIME ZONE c."time_zone")::date
FROM "companies" c WHERE c."id" = s."company_id" AND s."posting_date" IS NULL;
--> statement-breakpoint
UPDATE "job_sheets" SET "posting_date" = ("created_at" AT TIME ZONE 'Asia/Kolkata')::date WHERE "posting_date" IS NULL;
--> statement-breakpoint
ALTER TABLE "job_sheets" ALTER COLUMN "posting_date" SET DEFAULT current_date;
--> statement-breakpoint
ALTER TABLE "job_sheets" ALTER COLUMN "posting_date" SET NOT NULL;
--> statement-breakpoint
-- The Job Sheet list sorts and filters by it (ERPNext's list shows Posting Date)
CREATE INDEX IF NOT EXISTS "job_sheets_posting_date" ON "job_sheets" ("tenant_id", "posting_date");
