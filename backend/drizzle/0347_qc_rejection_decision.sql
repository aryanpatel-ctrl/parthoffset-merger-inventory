-- In-process QC rejected sheets (owner 2026-12-26): every rejected lot gets a decision. QC splits it into sorted good
-- (found good on sorting: accepted), use as is (accepted under a concession, with why), rework (back to rework, checked
-- again) and scrap, with the cause (Master › Reasons › QC rejection cause). Scrap leaves the job short: it is made up (a
-- make-up work order for the same job) or closed short with a reason. No settings: QC decides each time
DO $$
DECLARE def text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint WHERE conname = 'reasons_kind' AND conrelid = 'public.reasons'::regclass;
  IF def IS NULL OR position('''qc_cause''' in def) > 0 THEN RETURN; END IF;
  def := replace(def, 'ARRAY[', 'ARRAY[''qc_cause''::text, ');
  EXECUTE 'ALTER TABLE "reasons" DROP CONSTRAINT "reasons_kind"';
  EXECUTE 'ALTER TABLE "reasons" ADD CONSTRAINT "reasons_kind" ' || def;
END $$;
--> statement-breakpoint
ALTER TABLE "work_orders" ADD COLUMN "make_up_of" uuid;
--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_make_up_fk" FOREIGN KEY ("tenant_id","make_up_of") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "work_orders_make_up_fk_idx" ON "work_orders" USING btree ("tenant_id","make_up_of");
--> statement-breakpoint
DROP INDEX "work_orders_one_live";
--> statement-breakpoint
CREATE UNIQUE INDEX "work_orders_one_live" ON "work_orders" USING btree ("tenant_id","job_plan_id") WHERE "work_orders"."cancelled_at" is null and "work_orders"."make_up_of" is null;
--> statement-breakpoint
CREATE TABLE "work_order_qc_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"wo_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"output_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"sorted_qty" integer DEFAULT 0 NOT NULL,
	"use_as_is_qty" integer DEFAULT 0 NOT NULL,
	"rework_qty" integer DEFAULT 0 NOT NULL,
	"scrap_qty" integer DEFAULT 0 NOT NULL,
	"cause_id" uuid NOT NULL,
	"concession" text,
	"note" text,
	"shortage" text,
	"short_reason_id" uuid,
	"short_note" text,
	"make_up_wo_id" uuid,
	"settled_by" uuid,
	"settled_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" uuid,
	"cancel_reason" text,
	CONSTRAINT "work_order_qc_decisions_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "work_order_qc_decisions_figures" CHECK ("work_order_qc_decisions"."seq" > 0 and "work_order_qc_decisions"."quantity" > 0 and "work_order_qc_decisions"."sorted_qty" >= 0 and "work_order_qc_decisions"."use_as_is_qty" >= 0 and "work_order_qc_decisions"."rework_qty" >= 0 and "work_order_qc_decisions"."scrap_qty" >= 0
		and "work_order_qc_decisions"."sorted_qty" + "work_order_qc_decisions"."use_as_is_qty" + "work_order_qc_decisions"."rework_qty" + "work_order_qc_decisions"."scrap_qty" = "work_order_qc_decisions"."quantity"
		and ("work_order_qc_decisions"."use_as_is_qty" = 0 or "work_order_qc_decisions"."concession" is not null)),
	CONSTRAINT "work_order_qc_decisions_shortage" CHECK (("work_order_qc_decisions"."shortage" is null or ("work_order_qc_decisions"."scrap_qty" > 0 and "work_order_qc_decisions"."settled_at" is not null))
		and ("work_order_qc_decisions"."shortage" is null or "work_order_qc_decisions"."shortage" in ('make_up', 'close_short'))
		and (("work_order_qc_decisions"."shortage" = 'make_up') = ("work_order_qc_decisions"."make_up_wo_id" is not null))
		and (("work_order_qc_decisions"."shortage" = 'close_short') = ("work_order_qc_decisions"."short_reason_id" is not null))),
	CONSTRAINT "work_order_qc_decisions_texts" CHECK (("work_order_qc_decisions"."concession" is null or length("work_order_qc_decisions"."concession") between 3 and 500)
		and ("work_order_qc_decisions"."note" is null or length("work_order_qc_decisions"."note") <= 500) and ("work_order_qc_decisions"."short_note" is null or length("work_order_qc_decisions"."short_note") <= 500)
		and ("work_order_qc_decisions"."cancel_reason" is null or length("work_order_qc_decisions"."cancel_reason") <= 500))
);
--> statement-breakpoint
ALTER TABLE "work_order_qc_decisions" ADD CONSTRAINT "work_order_qc_decisions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_qc_decisions" ADD CONSTRAINT "work_order_qc_decisions_run_fk" FOREIGN KEY ("tenant_id","run_id") REFERENCES "public"."work_order_runs"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_qc_decisions" ADD CONSTRAINT "work_order_qc_decisions_wo_fk" FOREIGN KEY ("tenant_id","wo_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_qc_decisions" ADD CONSTRAINT "work_order_qc_decisions_output_fk" FOREIGN KEY ("tenant_id","output_id") REFERENCES "public"."work_order_outputs"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_qc_decisions" ADD CONSTRAINT "work_order_qc_decisions_cause_fk" FOREIGN KEY ("tenant_id","cause_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_qc_decisions" ADD CONSTRAINT "work_order_qc_decisions_short_reason_fk" FOREIGN KEY ("tenant_id","short_reason_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_qc_decisions" ADD CONSTRAINT "work_order_qc_decisions_make_up_fk" FOREIGN KEY ("tenant_id","make_up_wo_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "work_order_qc_decisions_run_fk_idx" ON "work_order_qc_decisions" USING btree ("tenant_id","run_id");
--> statement-breakpoint
CREATE INDEX "work_order_qc_decisions_wo_fk_idx" ON "work_order_qc_decisions" USING btree ("tenant_id","wo_id");
--> statement-breakpoint
CREATE INDEX "work_order_qc_decisions_output_fk_idx" ON "work_order_qc_decisions" USING btree ("tenant_id","output_id");
--> statement-breakpoint
CREATE INDEX "work_order_qc_decisions_cause_fk_idx" ON "work_order_qc_decisions" USING btree ("tenant_id","cause_id");
--> statement-breakpoint
CREATE INDEX "work_order_qc_decisions_short_reason_fk_idx" ON "work_order_qc_decisions" USING btree ("tenant_id","short_reason_id");
--> statement-breakpoint
CREATE INDEX "work_order_qc_decisions_make_up_fk_idx" ON "work_order_qc_decisions" USING btree ("tenant_id","make_up_wo_id");
--> statement-breakpoint
ALTER TABLE "work_order_qc_decisions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "work_order_qc_decisions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "work_order_qc_decisions" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- The causes' starting list for every company that keeps its own reasons already (a new one loads it with its starting values)
INSERT INTO "reasons" ("tenant_id", "kind", "code", "label", "needs_note")
SELECT t."tenant_id", 'qc_cause', v.code, v.label, v.needs_note
FROM (SELECT DISTINCT "tenant_id" FROM "reasons") t
CROSS JOIN (VALUES ('MACHINE', 'Our machine', false), ('OPERATOR', 'Our operator', false), ('STEP_BEFORE', 'The step before', false),
  ('MATERIAL', 'Material (supplier)', false), ('JOB_WORKER', 'Job worker', false), ('OTHER', 'Other', true)) AS v(code, label, needs_note)
ON CONFLICT ("tenant_id", "kind", "code") DO NOTHING;
