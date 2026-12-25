-- Manufacturing step 12 (the 40-page PDF pages 23, 26 and 29): extra material asked above the plan and approved, the
-- scan ID an output entry was posted with (posted again it is one entry), and shift handovers with their counts
ALTER TABLE "work_order_outputs" ADD COLUMN "scan_id" text;
--> statement-breakpoint
ALTER TABLE "work_order_outputs" ADD CONSTRAINT "work_order_outputs_scan_text" CHECK ("work_order_outputs"."scan_id" is null or length("work_order_outputs"."scan_id") between 1 and 80);
--> statement-breakpoint
CREATE UNIQUE INDEX "work_order_outputs_scan" ON "work_order_outputs" USING btree ("run_id","scan_id") WHERE "work_order_outputs"."scan_id" is not null;
--> statement-breakpoint
CREATE TABLE "work_order_extras" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"wo_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"mr_line_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"uom" text NOT NULL,
	"reason" text NOT NULL,
	"entry_no" integer,
	"status" text DEFAULT 'asked' NOT NULL,
	"asked_by" uuid,
	"asked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"approved_qty" numeric(18, 3),
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"issue_id" uuid,
	CONSTRAINT "work_order_extras_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "work_order_extras_state" CHECK ("work_order_extras"."seq" > 0 and "work_order_extras"."quantity" > 0 and "work_order_extras"."status" in ('asked', 'approved', 'rejected')
		and ("work_order_extras"."status" = 'approved') = ("work_order_extras"."approved_qty" is not null) and ("work_order_extras"."approved_qty" is null or "work_order_extras"."approved_qty" > 0)
		and ("work_order_extras"."status" = 'asked') = ("work_order_extras"."decided_at" is null) and ("work_order_extras"."entry_no" is null or "work_order_extras"."entry_no" > 0)),
	CONSTRAINT "work_order_extras_texts" CHECK (length("work_order_extras"."reason") between 5 and 500 and ("work_order_extras"."decision_note" is null or length("work_order_extras"."decision_note") <= 500))
);
--> statement-breakpoint
CREATE TABLE "work_order_handovers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"wo_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"from_operator_id" uuid,
	"to_operator_id" uuid NOT NULL,
	"from_shift_id" uuid,
	"to_shift_id" uuid,
	"meter_reading" text,
	"note" text,
	"counts" jsonb NOT NULL,
	"status" text NOT NULL,
	"resolution" text,
	"resolve_note" text,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	"material_doc_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_order_handovers_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "work_order_handovers_state" CHECK ("work_order_handovers"."seq" > 0 and "work_order_handovers"."status" in ('matched', 'open', 'resolved')
		and ("work_order_handovers"."status" = 'resolved') = ("work_order_handovers"."resolved_at" is not null) and ("work_order_handovers"."resolution" is null or "work_order_handovers"."resolution" in ('found', 'lost'))
		and ("work_order_handovers"."status" = 'resolved') = ("work_order_handovers"."resolution" is not null)),
	CONSTRAINT "work_order_handovers_texts" CHECK (("work_order_handovers"."meter_reading" is null or length("work_order_handovers"."meter_reading") <= 60) and ("work_order_handovers"."note" is null or length("work_order_handovers"."note") <= 500)
		and ("work_order_handovers"."resolve_note" is null or length("work_order_handovers"."resolve_note") <= 500))
);
--> statement-breakpoint
ALTER TABLE "work_order_extras" ADD CONSTRAINT "work_order_extras_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_extras" ADD CONSTRAINT "work_order_extras_wo_fk" FOREIGN KEY ("tenant_id","wo_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_extras" ADD CONSTRAINT "work_order_extras_mr_line_fk" FOREIGN KEY ("tenant_id","mr_line_id") REFERENCES "public"."mr_lines"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_extras" ADD CONSTRAINT "work_order_extras_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_extras" ADD CONSTRAINT "work_order_extras_issue_fk" FOREIGN KEY ("tenant_id","issue_id") REFERENCES "public"."material_issues"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_handovers" ADD CONSTRAINT "work_order_handovers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_handovers" ADD CONSTRAINT "work_order_handovers_run_fk" FOREIGN KEY ("tenant_id","run_id") REFERENCES "public"."work_order_runs"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_handovers" ADD CONSTRAINT "work_order_handovers_wo_fk" FOREIGN KEY ("tenant_id","wo_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_handovers" ADD CONSTRAINT "work_order_handovers_from_operator_fk" FOREIGN KEY ("tenant_id","from_operator_id") REFERENCES "public"."floor_people"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_handovers" ADD CONSTRAINT "work_order_handovers_to_operator_fk" FOREIGN KEY ("tenant_id","to_operator_id") REFERENCES "public"."floor_people"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_handovers" ADD CONSTRAINT "work_order_handovers_from_shift_fk" FOREIGN KEY ("tenant_id","from_shift_id") REFERENCES "public"."shifts"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_handovers" ADD CONSTRAINT "work_order_handovers_to_shift_fk" FOREIGN KEY ("tenant_id","to_shift_id") REFERENCES "public"."shifts"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_handovers" ADD CONSTRAINT "work_order_handovers_material_doc_fk" FOREIGN KEY ("tenant_id","material_doc_id") REFERENCES "public"."material_documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "work_order_extras_wo_fk_idx" ON "work_order_extras" USING btree ("tenant_id","wo_id");
--> statement-breakpoint
CREATE INDEX "work_order_extras_mr_line_fk_idx" ON "work_order_extras" USING btree ("tenant_id","mr_line_id");
--> statement-breakpoint
CREATE INDEX "work_order_extras_item_fk_idx" ON "work_order_extras" USING btree ("tenant_id","item_id");
--> statement-breakpoint
CREATE INDEX "work_order_extras_issue_fk_idx" ON "work_order_extras" USING btree ("tenant_id","issue_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "work_order_extras_one_asked" ON "work_order_extras" USING btree ("mr_line_id") WHERE "work_order_extras"."status" = 'asked';
--> statement-breakpoint
CREATE INDEX "work_order_handovers_run_fk_idx" ON "work_order_handovers" USING btree ("tenant_id","run_id");
--> statement-breakpoint
CREATE INDEX "work_order_handovers_wo_fk_idx" ON "work_order_handovers" USING btree ("tenant_id","wo_id");
--> statement-breakpoint
CREATE INDEX "work_order_handovers_from_operator_fk_idx" ON "work_order_handovers" USING btree ("tenant_id","from_operator_id");
--> statement-breakpoint
CREATE INDEX "work_order_handovers_to_operator_fk_idx" ON "work_order_handovers" USING btree ("tenant_id","to_operator_id");
--> statement-breakpoint
CREATE INDEX "work_order_handovers_from_shift_fk_idx" ON "work_order_handovers" USING btree ("tenant_id","from_shift_id");
--> statement-breakpoint
CREATE INDEX "work_order_handovers_to_shift_fk_idx" ON "work_order_handovers" USING btree ("tenant_id","to_shift_id");
--> statement-breakpoint
CREATE INDEX "work_order_handovers_material_doc_fk_idx" ON "work_order_handovers" USING btree ("tenant_id","material_doc_id");
--> statement-breakpoint
ALTER TABLE "work_order_extras" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "work_order_extras" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "work_order_extras" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "work_order_handovers" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "work_order_handovers" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "work_order_handovers" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
UPDATE "roles" SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest("permissions" || ARRAY['workOrder_extra_issue']::text[]) AS p
), "updated_at" = now()
WHERE 'jobcardgenerate_update' = any("permissions") AND NOT ('workOrder_extra_issue' = any("permissions"));
