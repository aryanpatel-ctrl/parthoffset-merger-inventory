-- The operator's phone link (owner 2026-12-26): one personal link an operator, the job given to them, what they report
-- from the phone. The process may ask that QC (not the operator) passes the first sheet.
ALTER TABLE "operation_requirements" ADD COLUMN "first_piece_by_qc" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- A count still owed after a sudden stop (machine broken, plate problem); the operator's own Finish, while QC still checks
ALTER TABLE "work_order_runs" ADD COLUMN "count_due" boolean DEFAULT false NOT NULL, ADD COLUMN "operator_done_at" timestamp with time zone, ADD COLUMN "operator_done_reason" text, ADD COLUMN "operator_done_note" text;
--> statement-breakpoint
ALTER TABLE "work_order_runs" ADD CONSTRAINT "work_order_runs_operator_done" CHECK (("work_order_runs"."operator_done_at" is not null or ("work_order_runs"."operator_done_reason" is null and "work_order_runs"."operator_done_note" is null)) and ("work_order_runs"."operator_done_note" is null or length("work_order_runs"."operator_done_note") <= 500));
--> statement-breakpoint
CREATE TABLE "operator_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"opened_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid,
	CONSTRAINT "operator_links_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "operator_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"wo_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"person_id" uuid NOT NULL,
	"assigned_by" uuid,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "operator_jobs_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "operator_jobs_seq" CHECK ("operator_jobs"."seq" > 0)
);
--> statement-breakpoint
CREATE TABLE "operator_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"wo_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"person_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"result" text,
	"points" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"photo_file_id" uuid,
	"tool_id" uuid,
	"mr_line_id" uuid,
	"quantity" numeric(18, 3),
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answered_by" uuid,
	"answered_at" timestamp with time zone,
	CONSTRAINT "operator_reports_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "operator_reports_kind" CHECK ("operator_reports"."kind" in ('first_sheet', 'machine', 'tool', 'left_over') and "operator_reports"."seq" > 0),
	CONSTRAINT "operator_reports_status" CHECK ("operator_reports"."status" in ('open', 'new_needed', 'done')),
	CONSTRAINT "operator_reports_result" CHECK (("operator_reports"."kind" = 'first_sheet') = ("operator_reports"."result" is not null) and ("operator_reports"."result" is null or "operator_reports"."result" in ('approved', 'rejected'))),
	CONSTRAINT "operator_reports_left" CHECK (("operator_reports"."kind" = 'left_over') = ("operator_reports"."mr_line_id" is not null and "operator_reports"."quantity" is not null) and ("operator_reports"."quantity" is null or "operator_reports"."quantity" > 0)),
	CONSTRAINT "operator_reports_note" CHECK ("operator_reports"."note" is null or length("operator_reports"."note") <= 500)
);
--> statement-breakpoint
ALTER TABLE "operator_links" ADD CONSTRAINT "operator_links_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "operator_links" ADD CONSTRAINT "operator_links_person_fk" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."floor_people"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "operator_jobs" ADD CONSTRAINT "operator_jobs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "operator_jobs" ADD CONSTRAINT "operator_jobs_wo_fk" FOREIGN KEY ("tenant_id","wo_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "operator_jobs" ADD CONSTRAINT "operator_jobs_person_fk" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."floor_people"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "operator_reports" ADD CONSTRAINT "operator_reports_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "operator_reports" ADD CONSTRAINT "operator_reports_wo_fk" FOREIGN KEY ("tenant_id","wo_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "operator_reports" ADD CONSTRAINT "operator_reports_person_fk" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."floor_people"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "operator_reports" ADD CONSTRAINT "operator_reports_tool_fk" FOREIGN KEY ("tenant_id","tool_id") REFERENCES "public"."tools"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "operator_reports" ADD CONSTRAINT "operator_reports_mr_line_fk" FOREIGN KEY ("tenant_id","mr_line_id") REFERENCES "public"."mr_lines"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "operator_links_token" ON "operator_links" USING btree ("token_hash");
--> statement-breakpoint
CREATE UNIQUE INDEX "operator_links_one_live" ON "operator_links" USING btree ("tenant_id","person_id") WHERE "operator_links"."revoked_at" is null;
--> statement-breakpoint
CREATE INDEX "operator_links_person_fk_idx" ON "operator_links" USING btree ("tenant_id","person_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "operator_jobs_one_live" ON "operator_jobs" USING btree ("wo_id","seq") WHERE "operator_jobs"."ended_at" is null;
--> statement-breakpoint
CREATE INDEX "operator_jobs_wo_fk_idx" ON "operator_jobs" USING btree ("tenant_id","wo_id");
--> statement-breakpoint
CREATE INDEX "operator_jobs_person_fk_idx" ON "operator_jobs" USING btree ("tenant_id","person_id");
--> statement-breakpoint
CREATE INDEX "operator_reports_wo_fk_idx" ON "operator_reports" USING btree ("tenant_id","wo_id");
--> statement-breakpoint
CREATE INDEX "operator_reports_person_fk_idx" ON "operator_reports" USING btree ("tenant_id","person_id");
--> statement-breakpoint
CREATE INDEX "operator_reports_tool_fk_idx" ON "operator_reports" USING btree ("tenant_id","tool_id");
--> statement-breakpoint
CREATE INDEX "operator_reports_mr_line_fk_idx" ON "operator_reports" USING btree ("tenant_id","mr_line_id");
--> statement-breakpoint
ALTER TABLE "operator_links" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "operator_links" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "operator_links" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "operator_jobs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "operator_jobs" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "operator_jobs" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "operator_reports" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "operator_reports" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "operator_reports" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- Why more material is asked: its own kind of reason
DO $$ DECLARE def text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint WHERE conname = 'reasons_kind' AND conrelid = 'public.reasons'::regclass;
  IF def IS NULL OR position('''extra_material''' in def) > 0 THEN RETURN; END IF;
  def := replace(def, 'ARRAY[', 'ARRAY[''extra_material''::text, ');
  EXECUTE 'ALTER TABLE "reasons" DROP CONSTRAINT "reasons_kind"';
  EXECUTE 'ALTER TABLE "reasons" ADD CONSTRAINT "reasons_kind" ' || def;
END $$;
--> statement-breakpoint
INSERT INTO "reasons" ("tenant_id", "kind", "code", "label", "needs_note")
SELECT t."tenant_id", v.kind, v.code, v.label, v.code = 'OTHER'
FROM (SELECT DISTINCT "tenant_id" FROM "reasons") t
CROSS JOIN (VALUES ('downtime', 'BREAK', 'Tea / lunch break'), ('downtime', 'SHIFT_OVER', 'Shift over'), ('downtime', 'DAY_OVER', 'Day over'),
  ('extra_material', 'SPOILED', 'Sheets spoiled'), ('extra_material', 'SHORT', 'Less was given'), ('extra_material', 'MORE', 'More is needed'), ('extra_material', 'OTHER', 'Other')) AS v(kind, code, label)
ON CONFLICT ("tenant_id", "kind", "code") DO NOTHING;
