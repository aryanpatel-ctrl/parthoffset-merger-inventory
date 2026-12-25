-- Manufacturing step 1, built from scratch (owner 2026-12-24; backend/docs/manufacturing-plan-2026-12-24.md): the Job
-- Plan made from a completed Job Sheet — its route (each step in house, outside or either), each step's quantity in and
-- out, and its material lines (board, ink, coating, film, glue, packing), each Complete or Incomplete (the owner's PDF
-- "Job sheet to shop floor", page 2: a missing rate is Incomplete, never zero). A document JP-YYYY-####: draft →
-- approved (frozen) → cancelled with a reason; one live plan a Job Sheet.
CREATE TABLE "job_plans" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"job_sheet_id" uuid NOT NULL,
	"sheet_revision" integer NOT NULL,
	"target_qty" integer NOT NULL,
	"ups" integer NOT NULL,
	"paper_cut" integer NOT NULL,
	"gross_sheets" integer NOT NULL,
	"allowance" text DEFAULT 'job_sheet' NOT NULL,
	"calc_status" text DEFAULT 'incomplete' NOT NULL,
	"notes" text,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_plans_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "job_plans_figures" CHECK ("job_plans"."sheet_revision" > 0 and "job_plans"."target_qty" > 0 and "job_plans"."ups" > 0 and "job_plans"."paper_cut" > 0 and "job_plans"."gross_sheets" >= 0),
	CONSTRAINT "job_plans_allowance" CHECK ("job_plans"."allowance" in ('job_sheet', 'steps')),
	CONSTRAINT "job_plans_calc_status" CHECK ("job_plans"."calc_status" in ('complete', 'incomplete')),
	CONSTRAINT "job_plans_approved" CHECK (("job_plans"."approved_by" is null) = ("job_plans"."approved_at" is null) and ("job_plans"."approved_at" is null or "job_plans"."calc_status" = 'complete')),
	CONSTRAINT "job_plans_notes" CHECK ("job_plans"."notes" is null or length("job_plans"."notes") <= 2000)
);
--> statement-breakpoint
CREATE TABLE "job_plan_steps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"operation" text NOT NULL,
	"after" integer[] DEFAULT '{}'::integer[] NOT NULL,
	"allowed_mode" text NOT NULL,
	"mode" text,
	"yield_pct" numeric(5, 2) DEFAULT '100' NOT NULL,
	"setup_loss" integer DEFAULT 0 NOT NULL,
	"machine_id" uuid,
	"in_qty" integer,
	"in_unit" text,
	"out_qty" integer,
	"out_unit" text,
	"how" text,
	CONSTRAINT "job_plan_steps_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "job_plan_steps_seq_positive" CHECK ("job_plan_steps"."seq" > 0),
	CONSTRAINT "job_plan_steps_modes" CHECK ("job_plan_steps"."allowed_mode" in ('in_house', 'outside', 'either') and ("job_plan_steps"."mode" is null or "job_plan_steps"."mode" in ('in_house', 'outside')) and ("job_plan_steps"."mode" is null or "job_plan_steps"."allowed_mode" = 'either' or "job_plan_steps"."mode" = "job_plan_steps"."allowed_mode")),
	CONSTRAINT "job_plan_steps_yield" CHECK ("job_plan_steps"."yield_pct" > 0 and "job_plan_steps"."yield_pct" <= 100),
	CONSTRAINT "job_plan_steps_setup_loss" CHECK ("job_plan_steps"."setup_loss" >= 0),
	CONSTRAINT "job_plan_steps_quantities" CHECK (coalesce("job_plan_steps"."in_qty", 0) >= 0 and coalesce("job_plan_steps"."out_qty", 0) >= 0),
	CONSTRAINT "job_plan_steps_how" CHECK ("job_plan_steps"."how" is null or length("job_plan_steps"."how") <= 500)
);
--> statement-breakpoint
CREATE TABLE "job_plan_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"kind" text NOT NULL,
	"step_seq" integer,
	"item_id" uuid,
	"item_name" text,
	"quantity" numeric(14, 3),
	"unit" text NOT NULL,
	"how" text DEFAULT '' NOT NULL,
	"status" text NOT NULL,
	"missing" text[] DEFAULT '{}'::text[] NOT NULL,
	CONSTRAINT "job_plan_lines_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "job_plan_lines_kind" CHECK ("job_plan_lines"."kind" in ('board', 'ink', 'coating', 'film', 'glue', 'packing')),
	CONSTRAINT "job_plan_lines_complete" CHECK (("job_plan_lines"."status" = 'complete' and "job_plan_lines"."item_id" is not null and "job_plan_lines"."quantity" > 0 and cardinality("job_plan_lines"."missing") = 0)
    or ("job_plan_lines"."status" = 'incomplete' and "job_plan_lines"."quantity" is null and cardinality("job_plan_lines"."missing") > 0)),
	CONSTRAINT "job_plan_lines_texts" CHECK (length("job_plan_lines"."unit") between 1 and 30 and length("job_plan_lines"."how") <= 1000 and ("job_plan_lines"."item_name" is null or length("job_plan_lines"."item_name") <= 300))
);
--> statement-breakpoint
ALTER TABLE "job_plans" ADD CONSTRAINT "job_plans_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_plans" ADD CONSTRAINT "job_plans_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_plans" ADD CONSTRAINT "job_plans_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_plans" ADD CONSTRAINT "job_plans_job_sheet_fk" FOREIGN KEY ("tenant_id","job_sheet_id") REFERENCES "public"."job_sheets"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_plan_steps" ADD CONSTRAINT "job_plan_steps_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_plan_steps" ADD CONSTRAINT "job_plan_steps_plan_fk" FOREIGN KEY ("tenant_id","plan_id") REFERENCES "public"."job_plans"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_plan_steps" ADD CONSTRAINT "job_plan_steps_machine_fk" FOREIGN KEY ("tenant_id","machine_id") REFERENCES "public"."machines"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_plan_steps" ADD CONSTRAINT "job_plan_steps_operation_fk" FOREIGN KEY ("tenant_id","operation") REFERENCES "public"."operation_types"("tenant_id","code") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_plan_lines" ADD CONSTRAINT "job_plan_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_plan_lines" ADD CONSTRAINT "job_plan_lines_plan_fk" FOREIGN KEY ("tenant_id","plan_id") REFERENCES "public"."job_plans"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_plan_lines" ADD CONSTRAINT "job_plan_lines_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "job_plans_one_live" ON "job_plans" USING btree ("tenant_id","job_sheet_id") WHERE "job_plans"."cancelled_at" is null;
--> statement-breakpoint
CREATE INDEX "job_plans_job_sheet_fk_idx" ON "job_plans" USING btree ("tenant_id","job_sheet_id");
--> statement-breakpoint
CREATE INDEX "job_plans_plant_fk_idx" ON "job_plans" USING btree ("tenant_id","plant_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "job_plan_steps_seq" ON "job_plan_steps" USING btree ("plan_id","seq");
--> statement-breakpoint
CREATE INDEX "job_plan_steps_plan_fk_idx" ON "job_plan_steps" USING btree ("tenant_id","plan_id");
--> statement-breakpoint
CREATE INDEX "job_plan_steps_machine_fk_idx" ON "job_plan_steps" USING btree ("tenant_id","machine_id");
--> statement-breakpoint
CREATE INDEX "job_plan_steps_operation_fk_idx" ON "job_plan_steps" USING btree ("tenant_id","operation");
--> statement-breakpoint
CREATE UNIQUE INDEX "job_plan_lines_line_no" ON "job_plan_lines" USING btree ("plan_id","line_no");
--> statement-breakpoint
CREATE INDEX "job_plan_lines_plan_fk_idx" ON "job_plan_lines" USING btree ("tenant_id","plan_id");
--> statement-breakpoint
CREATE INDEX "job_plan_lines_item_fk_idx" ON "job_plan_lines" USING btree ("tenant_id","item_id");
--> statement-breakpoint
CREATE TRIGGER "job_plans_updated_at" BEFORE UPDATE ON "job_plans" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "job_plans" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "job_plans" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_plans" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "job_plan_steps" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "job_plan_steps" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_plan_steps" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "job_plan_lines" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "job_plan_lines" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_plan_lines" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- The plan's statuses (documents.status follows them: 0201)
INSERT INTO "meta"."doc_type_statuses" (doc_type, status) VALUES ('JP', 'draft'), ('JP', 'approved'), ('JP', 'cancelled') ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Approving a plan is its own right (PDF: the production manager approves; the maker may not approve their own): every
-- role that edits production after the Job Sheet (jobcardgenerate_update) gets it now; taken off on the Roles screen
UPDATE "roles" SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest("permissions" || ARRAY['jobPlan_approve']::text[]) AS p
), "updated_at" = now()
WHERE 'jobcardgenerate_update' = any("permissions") AND NOT ('jobPlan_approve' = any("permissions"));
