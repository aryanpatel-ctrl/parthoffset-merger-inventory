-- Subcontracting as ERPNext, without a BOM (owner 2026-12-02: "ERPNext docs, no BOM", "rate on order, bill outside";
-- ERPNext: Subcontracting Order, Stock Entry Send to Subcontractor, Subcontracting Receipt):
--   subcontracting_orders         an outside step's order to its job worker (document SCO-YYYY-####): the service (the
--                                 step's process) for a quantity of the step's pieces at a rate (Amount = Qty × Rate; the
--                                 job worker's bill stays in the accounts software), Required By. Draft → Open →
--                                 Partial Material Transferred → Material Transferred → Partially Received → Completed;
--                                 Closed by hand (the rest is not coming); Cancelled while nothing went
--   job_work_challans.subcontracting_order_id   a Send to Subcontractor (our Job Work Challan, GST Rule 55) made from it
--   subcontracting_receipts       what came back against an order (document SCR-YYYY-####): a draft moves nothing; its
--                                 Submit records each challan's inward and its QC (Accepted Qty, Rejected Qty: rework or
--                                 waste). Completed; Cancelled (its inwards cancelled)
--   subcontracting_receipt_items  one row per challan it receives against: Received, Accepted, Rejected Qty, what the
--                                 rejected are (rework / waste) and why, and the consumed lines (none: in the share back)
CREATE TABLE "subcontracting_orders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"opc_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"transaction_date" date NOT NULL,
	"schedule_date" date NOT NULL,
	"qty" numeric(18, 3) NOT NULL,
	"rate" numeric(14, 4) DEFAULT 0 NOT NULL,
	"note" text,
	"submitted_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subcontracting_orders_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "subcontracting_orders_qty" CHECK ("qty" > 0),
	CONSTRAINT "subcontracting_orders_rate" CHECK ("rate" >= 0),
	CONSTRAINT "subcontracting_orders_dates" CHECK ("schedule_date" >= "transaction_date"),
	CONSTRAINT "subcontracting_orders_note" CHECK ("note" is null or length("note") <= 1000)
);
--> statement-breakpoint
CREATE TABLE "subcontracting_receipts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"sco_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"posting_date" date NOT NULL,
	"supplier_doc_no" text,
	"vehicle_no" text,
	"remarks" text,
	"is_final" boolean DEFAULT false NOT NULL,
	"submitted_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subcontracting_receipts_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "subcontracting_receipts_remarks" CHECK ("remarks" is null or length("remarks") <= 1000)
);
--> statement-breakpoint
CREATE TABLE "subcontracting_receipt_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"receipt_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"challan_id" uuid NOT NULL,
	"received_qty" numeric(18, 3) NOT NULL,
	"accepted_qty" numeric(18, 3) DEFAULT 0 NOT NULL,
	"rejected_qty" numeric(18, 3) DEFAULT 0 NOT NULL,
	"rejected_as" text,
	"rejection_reason" text,
	"waste_reason_id" uuid,
	"lines" jsonb,
	"inward_no" integer,
	CONSTRAINT "subcontracting_receipt_items_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "subcontracting_receipt_items_line_no_positive" CHECK ("line_no" > 0),
	CONSTRAINT "subcontracting_receipt_items_qty" CHECK ("received_qty" > 0 and "accepted_qty" >= 0 and "rejected_qty" >= 0),
	CONSTRAINT "subcontracting_receipt_items_rejected_as" CHECK ("rejected_as" is null or "rejected_as" in ('rework', 'waste'))
);
--> statement-breakpoint
ALTER TABLE "job_work_challans" ADD COLUMN "subcontracting_order_id" uuid;
--> statement-breakpoint
ALTER TABLE "subcontracting_orders" ADD CONSTRAINT "subcontracting_orders_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "subcontracting_orders" ADD CONSTRAINT "subcontracting_orders_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "subcontracting_orders" ADD CONSTRAINT "subcontracting_orders_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "subcontracting_orders" ADD CONSTRAINT "subcontracting_orders_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "subcontracting_orders" ADD CONSTRAINT "subcontracting_orders_opc_fk" FOREIGN KEY ("tenant_id","opc_id") REFERENCES "public"."operation_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "subcontracting_orders" ADD CONSTRAINT "subcontracting_orders_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "subcontracting_orders" ADD CONSTRAINT "subcontracting_orders_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "subcontracting_receipts" ADD CONSTRAINT "subcontracting_receipts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "subcontracting_receipts" ADD CONSTRAINT "subcontracting_receipts_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "subcontracting_receipts" ADD CONSTRAINT "subcontracting_receipts_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "subcontracting_receipts" ADD CONSTRAINT "subcontracting_receipts_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "subcontracting_receipts" ADD CONSTRAINT "subcontracting_receipts_sco_fk" FOREIGN KEY ("tenant_id","sco_id") REFERENCES "public"."subcontracting_orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "subcontracting_receipts" ADD CONSTRAINT "subcontracting_receipts_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "subcontracting_receipt_items" ADD CONSTRAINT "subcontracting_receipt_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "subcontracting_receipt_items" ADD CONSTRAINT "subcontracting_receipt_items_receipt_fk" FOREIGN KEY ("tenant_id","receipt_id") REFERENCES "public"."subcontracting_receipts"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "subcontracting_receipt_items" ADD CONSTRAINT "subcontracting_receipt_items_challan_fk" FOREIGN KEY ("tenant_id","challan_id") REFERENCES "public"."job_work_challans"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "subcontracting_receipt_items" ADD CONSTRAINT "subcontracting_receipt_items_waste_reason_fk" FOREIGN KEY ("tenant_id","waste_reason_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_challans" ADD CONSTRAINT "job_work_challans_subcontracting_order_fk" FOREIGN KEY ("tenant_id","subcontracting_order_id") REFERENCES "public"."subcontracting_orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "subcontracting_orders_company_id_fk_idx" ON "subcontracting_orders" USING btree ("tenant_id","company_id");
--> statement-breakpoint
CREATE INDEX "subcontracting_orders_plant_id_fk_idx" ON "subcontracting_orders" USING btree ("tenant_id","plant_id");
--> statement-breakpoint
CREATE INDEX "subcontracting_orders_opc_id_fk_idx" ON "subcontracting_orders" USING btree ("tenant_id","opc_id");
--> statement-breakpoint
CREATE INDEX "subcontracting_orders_card_id_fk_idx" ON "subcontracting_orders" USING btree ("tenant_id","card_id");
--> statement-breakpoint
CREATE INDEX "subcontracting_orders_supplier_id_fk_idx" ON "subcontracting_orders" USING btree ("tenant_id","supplier_id");
--> statement-breakpoint
CREATE INDEX "subcontracting_receipts_company_id_fk_idx" ON "subcontracting_receipts" USING btree ("tenant_id","company_id");
--> statement-breakpoint
CREATE INDEX "subcontracting_receipts_plant_id_fk_idx" ON "subcontracting_receipts" USING btree ("tenant_id","plant_id");
--> statement-breakpoint
CREATE INDEX "subcontracting_receipts_sco_id_fk_idx" ON "subcontracting_receipts" USING btree ("tenant_id","sco_id");
--> statement-breakpoint
CREATE INDEX "subcontracting_receipts_supplier_id_fk_idx" ON "subcontracting_receipts" USING btree ("tenant_id","supplier_id");
--> statement-breakpoint
CREATE INDEX "subcontracting_receipt_items_receipt_id_fk_idx" ON "subcontracting_receipt_items" USING btree ("tenant_id","receipt_id");
--> statement-breakpoint
CREATE INDEX "subcontracting_receipt_items_challan_id_fk_idx" ON "subcontracting_receipt_items" USING btree ("tenant_id","challan_id");
--> statement-breakpoint
CREATE INDEX "subcontracting_receipt_items_waste_reason_id_fk_idx" ON "subcontracting_receipt_items" USING btree ("tenant_id","waste_reason_id");
--> statement-breakpoint
CREATE INDEX "job_work_challans_subcontracting_order_id_fk_idx" ON "job_work_challans" USING btree ("tenant_id","subcontracting_order_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "subcontracting_receipt_items_line_no" ON "subcontracting_receipt_items" USING btree ("receipt_id","line_no");
--> statement-breakpoint
CREATE UNIQUE INDEX "subcontracting_receipt_items_once" ON "subcontracting_receipt_items" USING btree ("receipt_id","challan_id");
--> statement-breakpoint
CREATE TRIGGER "subcontracting_receipt_items_line_no" BEFORE INSERT ON "subcontracting_receipt_items" FOR EACH ROW EXECUTE FUNCTION "next_line_no"('receipt_id');
--> statement-breakpoint
CREATE TRIGGER "subcontracting_orders_updated_at" BEFORE UPDATE ON "subcontracting_orders" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER "subcontracting_receipts_updated_at" BEFORE UPDATE ON "subcontracting_receipts" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "subcontracting_orders" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "subcontracting_orders" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "subcontracting_orders" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "subcontracting_receipts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "subcontracting_receipts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "subcontracting_receipts" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "subcontracting_receipt_items" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "subcontracting_receipt_items" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "subcontracting_receipt_items" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- The statuses (documents.status follows them: 0201), ERPNext's
INSERT INTO "meta"."doc_type_statuses" (doc_type, status) VALUES
  ('SCO', 'draft'), ('SCO', 'open'), ('SCO', 'partial_material_transferred'), ('SCO', 'material_transferred'), ('SCO', 'partially_received'), ('SCO', 'completed'), ('SCO', 'closed'), ('SCO', 'cancelled'),
  ('SCR', 'draft'), ('SCR', 'completed'), ('SCR', 'cancelled')
ON CONFLICT DO NOTHING;
