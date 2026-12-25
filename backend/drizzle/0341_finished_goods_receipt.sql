-- Manufacturing step 13: a work order's finished goods received (FGR), Final QC on them, the work order completed and
-- closed
INSERT INTO "meta"."doc_type_statuses" (doc_type, status) VALUES ('WO', 'completed'), ('WO', 'closed'),
  ('FGR', 'posted'), ('FGR', 'checked'), ('FGR', 'cancelled') ON CONFLICT DO NOTHING;
--> statement-breakpoint
ALTER TABLE "work_orders" ADD COLUMN "completed_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "work_orders" ADD COLUMN "completed_by" uuid;
--> statement-breakpoint
ALTER TABLE "work_orders" ADD COLUMN "complete_note" text;
--> statement-breakpoint
ALTER TABLE "work_orders" ADD COLUMN "closed_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "work_orders" ADD COLUMN "closed_by" uuid;
--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_complete_note" CHECK ("work_orders"."complete_note" is null or length("work_orders"."complete_note") between 5 and 500);
--> statement-breakpoint
CREATE TABLE "work_order_receipts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"wo_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"quantity" integer NOT NULL,
	"posting_date" date NOT NULL,
	"rate" numeric(18, 6) NOT NULL,
	"waits_qc" boolean NOT NULL,
	"material_doc_id" uuid NOT NULL,
	"qc_doc_id" uuid,
	"qc_at" timestamp with time zone,
	"qc_by" uuid,
	"qc_note" text,
	"reversal_doc_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_order_receipts_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "work_order_receipts_figures" CHECK ("work_order_receipts"."seq" > 0 and "work_order_receipts"."quantity" > 0 and "work_order_receipts"."rate" >= 0 and ("work_order_receipts"."qc_note" is null or length("work_order_receipts"."qc_note") <= 500))
);
--> statement-breakpoint
CREATE TABLE "work_order_receipt_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"receipt_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"order_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"batch" text NOT NULL,
	"quantity" integer NOT NULL,
	"accepted" integer,
	"rejected" integer,
	"reject_reason" text,
	CONSTRAINT "work_order_receipt_lines_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "work_order_receipt_lines_figures" CHECK ("work_order_receipt_lines"."line_no" > 0 and "work_order_receipt_lines"."quantity" > 0 and ("work_order_receipt_lines"."accepted" is null) = ("work_order_receipt_lines"."rejected" is null)
		and ("work_order_receipt_lines"."accepted" is null or ("work_order_receipt_lines"."accepted" >= 0 and "work_order_receipt_lines"."rejected" >= 0 and "work_order_receipt_lines"."accepted" + "work_order_receipt_lines"."rejected" = "work_order_receipt_lines"."quantity"))
		and ("work_order_receipt_lines"."reject_reason" is null or length("work_order_receipt_lines"."reject_reason") between 5 and 500))
);
--> statement-breakpoint
ALTER TABLE "work_order_receipts" ADD CONSTRAINT "work_order_receipts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_receipts" ADD CONSTRAINT "work_order_receipts_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_receipts" ADD CONSTRAINT "work_order_receipts_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_receipts" ADD CONSTRAINT "work_order_receipts_wo_fk" FOREIGN KEY ("tenant_id","wo_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_receipts" ADD CONSTRAINT "work_order_receipts_material_doc_fk" FOREIGN KEY ("tenant_id","material_doc_id") REFERENCES "public"."material_documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_receipts" ADD CONSTRAINT "work_order_receipts_qc_doc_fk" FOREIGN KEY ("tenant_id","qc_doc_id") REFERENCES "public"."material_documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_receipts" ADD CONSTRAINT "work_order_receipts_reversal_doc_fk" FOREIGN KEY ("tenant_id","reversal_doc_id") REFERENCES "public"."material_documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_receipt_lines" ADD CONSTRAINT "work_order_receipt_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_receipt_lines" ADD CONSTRAINT "work_order_receipt_lines_receipt_fk" FOREIGN KEY ("tenant_id","receipt_id") REFERENCES "public"."work_order_receipts"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_receipt_lines" ADD CONSTRAINT "work_order_receipt_lines_order_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."orders_received"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_receipt_lines" ADD CONSTRAINT "work_order_receipt_lines_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "work_order_receipts_plant_fk_idx" ON "work_order_receipts" USING btree ("tenant_id","plant_id");
--> statement-breakpoint
CREATE INDEX "work_order_receipts_wo_fk_idx" ON "work_order_receipts" USING btree ("tenant_id","wo_id");
--> statement-breakpoint
CREATE INDEX "work_order_receipts_material_doc_fk_idx" ON "work_order_receipts" USING btree ("tenant_id","material_doc_id");
--> statement-breakpoint
CREATE INDEX "work_order_receipts_qc_doc_fk_idx" ON "work_order_receipts" USING btree ("tenant_id","qc_doc_id");
--> statement-breakpoint
CREATE INDEX "work_order_receipts_reversal_doc_fk_idx" ON "work_order_receipts" USING btree ("tenant_id","reversal_doc_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "work_order_receipt_lines_no" ON "work_order_receipt_lines" USING btree ("receipt_id","line_no");
--> statement-breakpoint
CREATE INDEX "work_order_receipt_lines_receipt_fk_idx" ON "work_order_receipt_lines" USING btree ("tenant_id","receipt_id");
--> statement-breakpoint
CREATE INDEX "work_order_receipt_lines_order_fk_idx" ON "work_order_receipt_lines" USING btree ("tenant_id","order_id");
--> statement-breakpoint
CREATE INDEX "work_order_receipt_lines_item_fk_idx" ON "work_order_receipt_lines" USING btree ("tenant_id","item_id");
--> statement-breakpoint
ALTER TABLE "work_order_receipts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "work_order_receipts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "work_order_receipts" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "work_order_receipt_lines" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "work_order_receipt_lines" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "work_order_receipt_lines" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
UPDATE "roles" SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest("permissions" || ARRAY['workOrder_complete']::text[]) AS p
), "updated_at" = now()
WHERE 'jobcardgenerate_update' = any("permissions") AND NOT ('workOrder_complete' = any("permissions"));
