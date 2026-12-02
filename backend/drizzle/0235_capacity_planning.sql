-- Production Planning Phase 1 (owner 2026-12-01; reports/erpnext-spec/production-planning/BUILD-PLAN.md): capacity
-- planning as ERPNext's Work Order and Job Card, its bugs done right.
--   1. job_cards.planned_start_date / planned_end_date (ERPNext: Work Order › Planned Start Date, Planned End Date):
--      the booking starts from the start; the end is the latest end of its booked steps. End never before start
--   2. machines.production_capacity (ERPNext: Workstation › Job Capacity, "Run parallel job cards in a workstation"):
--      1 or more, 1 for every machine there is (as before: one card at a time)
--   3. operation_cards.machine_type_id (ERPNext: Job Card › Workstation Type: the free machine of the type is booked) and
--      operation_cards.booking_note (why a step was not booked); job_card_plan_steps.machine_type_id (Production
--      Planning's choice of a Workstation Type for a step)
--   4. operation_card_scheduled_times (ERPNext: Job Card Scheduled Time): one row per working slot a booking takes,
--      written by the booking, gone with it. A card booked before this keeps one row for its whole booking

-- 1. Planned dates on the Work Order
ALTER TABLE "job_cards" ADD COLUMN IF NOT EXISTS "planned_start_date" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "job_cards" ADD COLUMN IF NOT EXISTS "planned_end_date" timestamp with time zone;
--> statement-breakpoint
-- A submitted job booked before: its booked steps give its dates
UPDATE "job_cards" c SET "planned_start_date" = b.s, "planned_end_date" = b.e
  FROM (SELECT o.card_id, min(o.planned_start) AS s, max(o.planned_end) AS e FROM "operation_cards" o
    JOIN "documents" d ON d.id = o.id JOIN "job_card_submissions" js ON js.id = o.submission_id AND js.withdrawn_at IS NULL
    WHERE o.planned_start IS NOT NULL AND o.kind = 'step' AND d.status <> 'cancelled' GROUP BY o.card_id) b
  WHERE b.card_id = c.id AND c.planned_start_date IS NULL;
--> statement-breakpoint
ALTER TABLE "job_cards" ADD CONSTRAINT "job_cards_planned_dates" CHECK ("job_cards"."planned_end_date" is null or "job_cards"."planned_start_date" is null or "job_cards"."planned_end_date" >= "job_cards"."planned_start_date");
--> statement-breakpoint
-- 2. Job Capacity
ALTER TABLE "machines" ADD COLUMN IF NOT EXISTS "production_capacity" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE "machines" ADD CONSTRAINT "machines_production_capacity" CHECK ("machines"."production_capacity" >= 1);
--> statement-breakpoint
-- 3. Workstation Type on a step, and why a step is not booked
ALTER TABLE "operation_cards" ADD COLUMN IF NOT EXISTS "machine_type_id" uuid;
--> statement-breakpoint
ALTER TABLE "operation_cards" ADD COLUMN IF NOT EXISTS "booking_note" text;
--> statement-breakpoint
ALTER TABLE "operation_cards" ADD CONSTRAINT "operation_cards_machine_type_fk" FOREIGN KEY ("tenant_id","machine_type_id") REFERENCES "public"."machine_types"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_cards_machine_type_id_fk_idx" ON "operation_cards" USING btree ("tenant_id","machine_type_id");
--> statement-breakpoint
ALTER TABLE "job_card_plan_steps" ADD COLUMN IF NOT EXISTS "machine_type_id" uuid;
--> statement-breakpoint
ALTER TABLE "job_card_plan_steps" ADD CONSTRAINT "job_card_plan_steps_machine_type_fk" FOREIGN KEY ("tenant_id","machine_type_id") REFERENCES "public"."machine_types"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_card_plan_steps_machine_type_id_fk_idx" ON "job_card_plan_steps" USING btree ("tenant_id","machine_type_id");
--> statement-breakpoint
-- 4. Scheduled Time, one row per working slot
CREATE TABLE "operation_card_scheduled_times" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"opc_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"from_time" timestamp with time zone NOT NULL,
	"to_time" timestamp with time zone NOT NULL,
	"time_in_mins" numeric(10, 2) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "operation_card_scheduled_times_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "operation_card_scheduled_times_line_no_positive" CHECK ("operation_card_scheduled_times"."line_no" > 0),
	CONSTRAINT "operation_card_scheduled_times_times" CHECK ("operation_card_scheduled_times"."to_time" > "operation_card_scheduled_times"."from_time" and "operation_card_scheduled_times"."time_in_mins" > 0)
);
--> statement-breakpoint
ALTER TABLE "operation_card_scheduled_times" ADD CONSTRAINT "operation_card_scheduled_times_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "operation_card_scheduled_times" ADD CONSTRAINT "operation_card_scheduled_times_opc_fk" FOREIGN KEY ("tenant_id","opc_id") REFERENCES "public"."operation_cards"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "operation_card_scheduled_times_opc_id_fk_idx" ON "operation_card_scheduled_times" USING btree ("tenant_id","opc_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "operation_card_scheduled_times_line_no" ON "operation_card_scheduled_times" USING btree ("opc_id","line_no");
--> statement-breakpoint
CREATE INDEX "operation_card_scheduled_times_from" ON "operation_card_scheduled_times" USING btree ("tenant_id","from_time");
--> statement-breakpoint
CREATE TRIGGER "operation_card_scheduled_times_line_no" BEFORE INSERT ON "operation_card_scheduled_times" FOR EACH ROW EXECUTE FUNCTION "next_line_no"('opc_id');
--> statement-breakpoint
ALTER TABLE "operation_card_scheduled_times" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "operation_card_scheduled_times" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "operation_card_scheduled_times" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- A card booked before: one row for its whole booking (re-planning it cuts it into its working slots)
INSERT INTO "operation_card_scheduled_times" ("tenant_id", "opc_id", "line_no", "from_time", "to_time", "time_in_mins")
  SELECT o.tenant_id, o.id, 1, o.planned_start, o.planned_end, round((extract(epoch FROM (o.planned_end - o.planned_start)) / 60)::numeric, 2)
  FROM "operation_cards" o WHERE o.planned_start IS NOT NULL AND o.planned_end > o.planned_start;
