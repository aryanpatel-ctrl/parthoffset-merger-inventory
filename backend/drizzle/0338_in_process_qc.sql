-- In-process QC (manufacturing step 9; the 40-page PDF pages 11-12 and 32): QC fills an operation's template for the
-- run's first sheet and for each lot (an output entry), splitting its good count into accepted, held, rework and
-- rejected; only the accepted count goes on to the next operation. A QC template keeps a version, raised by each change:
-- a record keeps the version and the points it was marked against
ALTER TABLE "qc_check_lists" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
-- A run keeps the QC its process asked when it started: a later change of the Process Master leaves it
ALTER TABLE "work_order_runs" ADD COLUMN "qc_first_sheet" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "work_order_runs" ADD COLUMN "qc_lots" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "work_order_runs" ADD COLUMN "qc_rework" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
CREATE TABLE "work_order_inspections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"wo_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"kind" text NOT NULL,
	"output_id" uuid,
	"from_bucket" text,
	"template_id" uuid NOT NULL,
	"template_name" text NOT NULL,
	"template_version" integer NOT NULL,
	"points" jsonb NOT NULL,
	"result" text NOT NULL,
	"quantity" integer DEFAULT 0 NOT NULL,
	"accepted_qty" integer DEFAULT 0 NOT NULL,
	"held_qty" integer DEFAULT 0 NOT NULL,
	"rework_qty" integer DEFAULT 0 NOT NULL,
	"rejected_qty" integer DEFAULT 0 NOT NULL,
	"hold_reason" text,
	"inspector_id" uuid NOT NULL,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cancelled_at" timestamp with time zone,
	CONSTRAINT "work_order_inspections_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "work_order_inspections_kind" CHECK ("work_order_inspections"."seq" > 0 and "work_order_inspections"."kind" in ('first_sheet', 'lot', 'recheck') and "work_order_inspections"."result" in ('approved', 'rejected')
		and ("work_order_inspections"."kind" = 'first_sheet') = ("work_order_inspections"."output_id" is null) and ("work_order_inspections"."kind" = 'recheck') = ("work_order_inspections"."from_bucket" is not null)
		and ("work_order_inspections"."from_bucket" is null or "work_order_inspections"."from_bucket" in ('held', 'rework'))),
	CONSTRAINT "work_order_inspections_figures" CHECK ("work_order_inspections"."quantity" >= 0 and "work_order_inspections"."accepted_qty" >= 0 and "work_order_inspections"."held_qty" >= 0 and "work_order_inspections"."rework_qty" >= 0 and "work_order_inspections"."rejected_qty" >= 0
		and "work_order_inspections"."accepted_qty" + "work_order_inspections"."held_qty" + "work_order_inspections"."rework_qty" + "work_order_inspections"."rejected_qty" = "work_order_inspections"."quantity"
		and ("work_order_inspections"."kind" <> 'first_sheet' or "work_order_inspections"."quantity" = 0) and ("work_order_inspections"."kind" = 'first_sheet' or "work_order_inspections"."quantity" > 0)
		and ("work_order_inspections"."result" = 'approved' or "work_order_inspections"."accepted_qty" = 0) and ("work_order_inspections"."held_qty" = 0 or "work_order_inspections"."hold_reason" is not null)),
	CONSTRAINT "work_order_inspections_texts" CHECK (("work_order_inspections"."note" is null or length("work_order_inspections"."note") <= 500) and ("work_order_inspections"."hold_reason" is null or length("work_order_inspections"."hold_reason") <= 500))
);
--> statement-breakpoint
ALTER TABLE "work_order_inspections" ADD CONSTRAINT "work_order_inspections_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_inspections" ADD CONSTRAINT "work_order_inspections_run_fk" FOREIGN KEY ("tenant_id","run_id") REFERENCES "public"."work_order_runs"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_inspections" ADD CONSTRAINT "work_order_inspections_wo_fk" FOREIGN KEY ("tenant_id","wo_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_inspections" ADD CONSTRAINT "work_order_inspections_output_fk" FOREIGN KEY ("tenant_id","output_id") REFERENCES "public"."work_order_outputs"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_inspections" ADD CONSTRAINT "work_order_inspections_template_fk" FOREIGN KEY ("tenant_id","template_id") REFERENCES "public"."qc_check_lists"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_inspections" ADD CONSTRAINT "work_order_inspections_inspector_fk" FOREIGN KEY ("tenant_id","inspector_id") REFERENCES "public"."floor_people"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "work_order_inspections_run_fk_idx" ON "work_order_inspections" USING btree ("tenant_id","run_id");
--> statement-breakpoint
CREATE INDEX "work_order_inspections_wo_fk_idx" ON "work_order_inspections" USING btree ("tenant_id","wo_id");
--> statement-breakpoint
CREATE INDEX "work_order_inspections_output_fk_idx" ON "work_order_inspections" USING btree ("tenant_id","output_id");
--> statement-breakpoint
CREATE INDEX "work_order_inspections_template_fk_idx" ON "work_order_inspections" USING btree ("tenant_id","template_id");
--> statement-breakpoint
CREATE INDEX "work_order_inspections_inspector_fk_idx" ON "work_order_inspections" USING btree ("tenant_id","inspector_id");
--> statement-breakpoint
ALTER TABLE "work_order_inspections" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "work_order_inspections" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "work_order_inspections" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- Recording in-process QC is its own right: every role that changes production work gets it now; taken off on the
-- Roles screen
UPDATE "roles" SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest("permissions" || ARRAY['workOrder_qc']::text[]) AS p
), "updated_at" = now()
WHERE 'jobcardgenerate_update' = any("permissions") AND NOT ('workOrder_qc' = any("permissions"));
