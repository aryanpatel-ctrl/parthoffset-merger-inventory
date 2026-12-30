-- The shop floor's new flow (owner 2026-12-28): one Job Sheet runs many sales orders together; every machine step is Make
-- Ready, then Production, each with its own time; sheets go from step to step as Good, Sorting and Scrap; Blanking turns
-- the sheets into pieces and every sales order goes on by itself from there
ALTER TABLE "operation_types" DROP CONSTRAINT "operation_types_code_form";
--> statement-breakpoint
ALTER TABLE "operation_types" DROP CONSTRAINT "operation_types_always_on";
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "built_in_operations"() RETURNS TABLE ("code" text, "label" text, "stage" text, "per_side" boolean, "uses_material" boolean, "seq" integer)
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
    ('blanking', 'Blanking', 'convert', false, false, 12),
    ('stripping', 'Stripping', 'piece', false, false, 13),
    ('pasting', 'Pasting', 'piece', false, true, 14),
    ('folding', 'Folding', 'piece', false, false, 15),
    ('binding', 'Binding', 'piece', false, false, 16),
    ('packing', 'Packing', 'pack', false, false, 17)
  ) AS b("code", "label", "stage", "per_side", "uses_material", "seq")
$$;
--> statement-breakpoint
-- A company with its own process called Blanking: its own keeps its name, marked, so the built-in one can come in
UPDATE "operation_types" SET "label" = "label" || ' (own)', "code" = CASE WHEN "code" = 'blanking' THEN 'blanking_own' ELSE "code" END WHERE NOT "is_builtin" AND (lower("label") = 'blanking' OR "code" = 'blanking');
--> statement-breakpoint
INSERT INTO "operation_types" ("tenant_id", "code", "label", "stage", "per_side", "uses_material", "status", "is_builtin")
  SELECT t.id, 'blanking', 'Blanking', 'convert', false, false, 1, true FROM "tenants" t ON CONFLICT DO NOTHING;
--> statement-breakpoint
ALTER TABLE "operation_types" ADD CONSTRAINT "operation_types_code_form" CHECK ("operation_types"."code" ~ '^[a-z][a-z0-9_]{1,40}$' and "operation_types"."is_builtin" = ("operation_types"."code" = any(array['sheeting', 'printing', 'coating', 'gang_separation', 'lamination', 'foil', 'spot_uv', 'emboss', 'die_cut', 'die_cut_emboss', 'guillotine', 'blanking', 'stripping', 'pasting', 'folding', 'binding', 'packing']::text[])));
--> statement-breakpoint
ALTER TABLE "operation_types" ADD CONSTRAINT "operation_types_always_on" CHECK ("operation_types"."status" = 1 or not ("operation_types"."code" = any(array['sheeting', 'printing', 'die_cut', 'blanking', 'packing']::text[])));
--> statement-breakpoint
-- An operation after Blanking is one sales order's own; plan_seq: the plan's step it does (empty: its own number)
ALTER TABLE "work_order_operations" ADD COLUMN "plan_seq" integer, ADD COLUMN "order_id" uuid;
--> statement-breakpoint
ALTER TABLE "work_order_operations" ADD CONSTRAINT "work_order_operations_order_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."orders_received"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "work_order_operations_order_fk_idx" ON "work_order_operations" USING btree ("tenant_id","order_id");
--> statement-breakpoint
-- A plan line one sales order alone uses (its glue)
ALTER TABLE "job_plan_lines" ADD COLUMN "order_id" uuid;
--> statement-breakpoint
ALTER TABLE "job_plan_lines" ADD CONSTRAINT "job_plan_lines_order_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."orders_received"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "job_plan_lines_order_fk_idx" ON "job_plan_lines" USING btree ("tenant_id","order_id");
--> statement-breakpoint
-- Where a run stands: make_ready, ready (Make Ready done), production, count (production stopped, its sheets to count),
-- counted. Empty: a run from before, or one at a job worker
ALTER TABLE "work_order_runs" ADD COLUMN "phase" text, ADD COLUMN "tools_ok_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "work_order_runs" ADD CONSTRAINT "work_order_runs_phase" CHECK ("work_order_runs"."phase" is null or ("work_order_runs"."phase" in ('make_ready', 'ready', 'production', 'count', 'counted') and "work_order_runs"."way" = 'in_house'));
--> statement-breakpoint
CREATE TABLE "work_order_run_phases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"operator_id" uuid,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_by" uuid,
	"ended_at" timestamp with time zone,
	"ended_by" uuid,
	CONSTRAINT "work_order_run_phases_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "work_order_run_phases_kind" CHECK ("work_order_run_phases"."kind" in ('make_ready', 'production') and ("work_order_run_phases"."ended_at" is null or "work_order_run_phases"."ended_at" >= "work_order_run_phases"."started_at"))
);
--> statement-breakpoint
CREATE TABLE "work_order_make_ready_uses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"category" text NOT NULL,
	"quantity" integer NOT NULL,
	"again" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_order_make_ready_uses_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "work_order_make_ready_uses_figures" CHECK ("work_order_make_ready_uses"."category" in ('good', 'sorting', 'scrap') and "work_order_make_ready_uses"."quantity" > 0)
);
--> statement-breakpoint
ALTER TABLE "work_order_run_phases" ADD CONSTRAINT "work_order_run_phases_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_run_phases" ADD CONSTRAINT "work_order_run_phases_run_fk" FOREIGN KEY ("tenant_id","run_id") REFERENCES "public"."work_order_runs"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "work_order_run_phases_run_fk_idx" ON "work_order_run_phases" USING btree ("tenant_id","run_id");
--> statement-breakpoint
ALTER TABLE "work_order_make_ready_uses" ADD CONSTRAINT "work_order_make_ready_uses_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_make_ready_uses" ADD CONSTRAINT "work_order_make_ready_uses_run_fk" FOREIGN KEY ("tenant_id","run_id") REFERENCES "public"."work_order_runs"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "work_order_make_ready_uses_run_fk_idx" ON "work_order_make_ready_uses" USING btree ("tenant_id","run_id");
--> statement-breakpoint
ALTER TABLE "work_order_run_phases" ADD CONSTRAINT "work_order_run_phases_operator_fk" FOREIGN KEY ("tenant_id","operator_id") REFERENCES "public"."floor_people"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "work_order_run_phases_operator_fk_idx" ON "work_order_run_phases" USING btree ("tenant_id","operator_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "work_order_run_phases_one_open" ON "work_order_run_phases" USING btree ("run_id") WHERE "work_order_run_phases"."ended_at" is null;
--> statement-breakpoint
-- An entry's Sorting and Scrap beside its Good; at Blanking an entry a sales order, and what its Sorting pieces were found
ALTER TABLE "work_order_outputs" ADD COLUMN "sorting_qty" integer DEFAULT 0 NOT NULL, ADD COLUMN "scrap_qty" integer DEFAULT 0 NOT NULL, ADD COLUMN "order_id" uuid,
  ADD COLUMN "sorting_good" integer, ADD COLUMN "sorting_bad" integer, ADD COLUMN "sorting_reason_id" uuid, ADD COLUMN "sorting_note" text, ADD COLUMN "sorting_by" uuid, ADD COLUMN "sorting_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "work_order_outputs" DROP CONSTRAINT "work_order_outputs_figures";
--> statement-breakpoint
ALTER TABLE "work_order_outputs" ADD CONSTRAINT "work_order_outputs_figures" CHECK ("work_order_outputs"."seq" > 0 and "work_order_outputs"."entry_no" > 0 and "work_order_outputs"."good_qty" >= 0 and "work_order_outputs"."waste_qty" >= 0 and "work_order_outputs"."sorting_qty" >= 0 and "work_order_outputs"."scrap_qty" >= 0
		and "work_order_outputs"."good_qty" + "work_order_outputs"."waste_qty" + "work_order_outputs"."sorting_qty" + "work_order_outputs"."scrap_qty" > 0 and "work_order_outputs"."input_qty" > 0 and ("work_order_outputs"."waste_qty" = 0 or "work_order_outputs"."waste_reason_id" is not null));
--> statement-breakpoint
ALTER TABLE "work_order_outputs" ADD CONSTRAINT "work_order_outputs_sorting" CHECK (("work_order_outputs"."sorting_good" is null) = ("work_order_outputs"."sorting_bad" is null) and ("work_order_outputs"."sorting_good" is null) = ("work_order_outputs"."sorting_at" is null)
		and ("work_order_outputs"."sorting_good" is null or ("work_order_outputs"."order_id" is not null and "work_order_outputs"."sorting_good" >= 0 and "work_order_outputs"."sorting_bad" >= 0 and "work_order_outputs"."sorting_good" + "work_order_outputs"."sorting_bad" = "work_order_outputs"."sorting_qty"))
		and (coalesce("work_order_outputs"."sorting_bad", 0) = 0 or "work_order_outputs"."sorting_reason_id" is not null) and ("work_order_outputs"."sorting_note" is null or length("work_order_outputs"."sorting_note") <= 500));
--> statement-breakpoint
ALTER TABLE "work_order_outputs" ADD CONSTRAINT "work_order_outputs_order_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."orders_received"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_outputs" ADD CONSTRAINT "work_order_outputs_sorting_reason_fk" FOREIGN KEY ("tenant_id","sorting_reason_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "work_order_outputs_order_fk_idx" ON "work_order_outputs" USING btree ("tenant_id","order_id");
--> statement-breakpoint
CREATE INDEX "work_order_outputs_sorting_reason_fk_idx" ON "work_order_outputs" USING btree ("tenant_id","sorting_reason_id");
--> statement-breakpoint
ALTER TABLE "work_order_run_phases" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "work_order_run_phases" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "work_order_run_phases" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "work_order_make_ready_uses" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "work_order_make_ready_uses" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "work_order_make_ready_uses" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
