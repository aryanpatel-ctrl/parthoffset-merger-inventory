CREATE TABLE "debit_note_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"debit_note_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"return_line_id" uuid NOT NULL,
	"po_line_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"uom" text NOT NULL,
	"unit_value" numeric(18, 6) NOT NULL,
	"taxable_amount" numeric(18, 2) NOT NULL,
	"gst_percent" numeric(5, 2) NOT NULL,
	"cgst_amount" numeric(18, 2) NOT NULL,
	"sgst_amount" numeric(18, 2) NOT NULL,
	"igst_amount" numeric(18, 2) NOT NULL,
	"amount" numeric(18, 2) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "debit_notes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"return_id" uuid NOT NULL,
	"po_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"is_inter_state" boolean NOT NULL,
	"taxable_amount" numeric(18, 2) NOT NULL,
	"cgst_amount" numeric(18, 2) NOT NULL,
	"sgst_amount" numeric(18, 2) NOT NULL,
	"igst_amount" numeric(18, 2) NOT NULL,
	"total_amount" numeric(18, 2) NOT NULL,
	"supplier_snapshot" jsonb NOT NULL,
	"settled_at" timestamp with time zone,
	"settled_by" uuid,
	"settlement_reference" text,
	"settlement_remarks" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "debit_notes_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "grn_inspection_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"inspection_id" uuid NOT NULL,
	"grn_line_id" uuid NOT NULL,
	"accepted_stock" numeric(18, 3) NOT NULL,
	"rejected_stock" numeric(18, 3) NOT NULL,
	"rejection_reason" text,
	"rejection_note" text,
	"remarks" text
);
--> statement-breakpoint
CREATE TABLE "grn_inspections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "grn_inspections_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"tenant_id" uuid NOT NULL,
	"grn_id" uuid NOT NULL,
	"inspected_by" uuid,
	"inspected_on" date NOT NULL,
	"notes" text,
	"reject_location_id" uuid,
	"material_doc_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "grn_inspections_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "grn_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"grn_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"po_line_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"uom" text NOT NULL,
	"received_stock" numeric(18, 3) NOT NULL,
	"challan_quantity" numeric(18, 3),
	"variance_reason" text,
	"variance_note" text,
	"supplier_batch" text DEFAULT '' NOT NULL,
	"batch" text NOT NULL,
	CONSTRAINT "grn_lines_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "grns" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"po_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"storage_location_id" uuid NOT NULL,
	"receipt_date" date NOT NULL,
	"challan_no" text,
	"challan_date" date,
	"vehicle_no" text,
	"lr_no" text,
	"remarks" text,
	"created_by" uuid,
	"sent_to_qc_at" timestamp with time zone,
	"sent_to_qc_by" uuid,
	"receipt_doc_id" uuid,
	"reversal_doc_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "grns_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "purchase_return_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"return_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"grn_line_id" uuid NOT NULL,
	"po_line_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"rejected_stock" numeric(18, 3) NOT NULL,
	"rejection_reason" text NOT NULL,
	"kept_stock" numeric(18, 3) DEFAULT '0' NOT NULL,
	"retest_stock" numeric(18, 3) DEFAULT '0' NOT NULL,
	"retest_passed_stock" numeric(18, 3) DEFAULT '0' NOT NULL,
	"scrapped_stock" numeric(18, 3) DEFAULT '0' NOT NULL,
	"returned_stock" numeric(18, 3) DEFAULT '0' NOT NULL,
	"debited_stock" numeric(18, 3) DEFAULT '0' NOT NULL,
	"scrap_closed_stock" numeric(18, 3) DEFAULT '0' NOT NULL,
	"unit_value" numeric(18, 6) NOT NULL,
	"gst_percent" numeric(5, 2) NOT NULL,
	"blocked_location_id" uuid NOT NULL,
	"blocked_batch" text NOT NULL,
	"keep_location_id" uuid NOT NULL,
	"keep_batch" text NOT NULL,
	CONSTRAINT "purchase_return_lines_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "purchase_returns" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"grn_id" uuid NOT NULL,
	"po_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"raised_seq" bigint NOT NULL,
	"is_inter_state" boolean NOT NULL,
	"taxable_amount" numeric(18, 2) NOT NULL,
	"cgst_amount" numeric(18, 2) NOT NULL,
	"sgst_amount" numeric(18, 2) NOT NULL,
	"igst_amount" numeric(18, 2) NOT NULL,
	"total_amount" numeric(18, 2) NOT NULL,
	"sent_at" timestamp with time zone,
	"sent_by" uuid,
	"sent_via" text,
	"decision" text,
	"decision_at" timestamp with time zone,
	"decision_by" uuid,
	"decision_remarks" text,
	"promised_date" date,
	"debit_note_id" uuid,
	"dispatch_date" date,
	"dispatch_challan_no" text,
	"dispatch_vehicle_no" text,
	"dispatch_lr_no" text,
	"dispatch_doc_id" uuid,
	"dispatched_by" uuid,
	"closed_at" timestamp with time zone,
	"close_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_returns_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "mr_lines" ADD COLUMN "parent_line_id" uuid;--> statement-breakpoint
ALTER TABLE "po_lines" ADD COLUMN "closed_short_stock" numeric(18, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "debit_note_lines" ADD CONSTRAINT "debit_note_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "debit_note_lines" ADD CONSTRAINT "debit_note_lines_note_fk" FOREIGN KEY ("tenant_id","debit_note_id") REFERENCES "public"."debit_notes"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "debit_note_lines" ADD CONSTRAINT "debit_note_lines_return_line_fk" FOREIGN KEY ("tenant_id","return_line_id") REFERENCES "public"."purchase_return_lines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "debit_note_lines" ADD CONSTRAINT "debit_note_lines_po_line_fk" FOREIGN KEY ("tenant_id","po_line_id") REFERENCES "public"."po_lines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "debit_note_lines" ADD CONSTRAINT "debit_note_lines_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "debit_notes" ADD CONSTRAINT "debit_notes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "debit_notes" ADD CONSTRAINT "debit_notes_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "debit_notes" ADD CONSTRAINT "debit_notes_return_fk" FOREIGN KEY ("tenant_id","return_id") REFERENCES "public"."purchase_returns"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "debit_notes" ADD CONSTRAINT "debit_notes_po_fk" FOREIGN KEY ("tenant_id","po_id") REFERENCES "public"."purchase_orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "debit_notes" ADD CONSTRAINT "debit_notes_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grn_inspection_lines" ADD CONSTRAINT "grn_inspection_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grn_inspection_lines" ADD CONSTRAINT "grn_inspection_lines_inspection_fk" FOREIGN KEY ("tenant_id","inspection_id") REFERENCES "public"."grn_inspections"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grn_inspection_lines" ADD CONSTRAINT "grn_inspection_lines_grn_line_fk" FOREIGN KEY ("tenant_id","grn_line_id") REFERENCES "public"."grn_lines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grn_inspections" ADD CONSTRAINT "grn_inspections_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grn_inspections" ADD CONSTRAINT "grn_inspections_grn_fk" FOREIGN KEY ("tenant_id","grn_id") REFERENCES "public"."grns"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grn_inspections" ADD CONSTRAINT "grn_inspections_doc_fk" FOREIGN KEY ("tenant_id","material_doc_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grn_inspections" ADD CONSTRAINT "grn_inspections_location_fk" FOREIGN KEY ("tenant_id","reject_location_id") REFERENCES "public"."storage_locations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grn_lines" ADD CONSTRAINT "grn_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grn_lines" ADD CONSTRAINT "grn_lines_grn_fk" FOREIGN KEY ("tenant_id","grn_id") REFERENCES "public"."grns"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grn_lines" ADD CONSTRAINT "grn_lines_po_line_fk" FOREIGN KEY ("tenant_id","po_line_id") REFERENCES "public"."po_lines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grn_lines" ADD CONSTRAINT "grn_lines_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grns" ADD CONSTRAINT "grns_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grns" ADD CONSTRAINT "grns_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grns" ADD CONSTRAINT "grns_po_fk" FOREIGN KEY ("tenant_id","po_id") REFERENCES "public"."purchase_orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grns" ADD CONSTRAINT "grns_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grns" ADD CONSTRAINT "grns_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grns" ADD CONSTRAINT "grns_location_fk" FOREIGN KEY ("tenant_id","storage_location_id") REFERENCES "public"."storage_locations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grns" ADD CONSTRAINT "grns_receipt_doc_fk" FOREIGN KEY ("tenant_id","receipt_doc_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grns" ADD CONSTRAINT "grns_reversal_doc_fk" FOREIGN KEY ("tenant_id","reversal_doc_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_return_lines" ADD CONSTRAINT "purchase_return_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_return_lines" ADD CONSTRAINT "purchase_return_lines_return_fk" FOREIGN KEY ("tenant_id","return_id") REFERENCES "public"."purchase_returns"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_return_lines" ADD CONSTRAINT "purchase_return_lines_grn_line_fk" FOREIGN KEY ("tenant_id","grn_line_id") REFERENCES "public"."grn_lines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_return_lines" ADD CONSTRAINT "purchase_return_lines_po_line_fk" FOREIGN KEY ("tenant_id","po_line_id") REFERENCES "public"."po_lines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_return_lines" ADD CONSTRAINT "purchase_return_lines_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_return_lines" ADD CONSTRAINT "purchase_return_lines_blocked_fk" FOREIGN KEY ("tenant_id","blocked_location_id") REFERENCES "public"."storage_locations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_return_lines" ADD CONSTRAINT "purchase_return_lines_keep_fk" FOREIGN KEY ("tenant_id","keep_location_id") REFERENCES "public"."storage_locations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_grn_fk" FOREIGN KEY ("tenant_id","grn_id") REFERENCES "public"."grns"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_po_fk" FOREIGN KEY ("tenant_id","po_id") REFERENCES "public"."purchase_orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_dispatch_doc_fk" FOREIGN KEY ("tenant_id","dispatch_doc_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_debit_note_fk" FOREIGN KEY ("tenant_id","debit_note_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "debit_note_lines_no" ON "debit_note_lines" USING btree ("debit_note_id","line_no");--> statement-breakpoint
CREATE UNIQUE INDEX "debit_notes_one_per_return" ON "debit_notes" USING btree ("return_id");--> statement-breakpoint
CREATE UNIQUE INDEX "grn_inspection_lines_line" ON "grn_inspection_lines" USING btree ("grn_line_id");--> statement-breakpoint
CREATE UNIQUE INDEX "grn_inspections_one_per_grn" ON "grn_inspections" USING btree ("grn_id");--> statement-breakpoint
CREATE UNIQUE INDEX "grn_lines_no" ON "grn_lines" USING btree ("grn_id","line_no");--> statement-breakpoint
CREATE UNIQUE INDEX "grn_lines_po_line" ON "grn_lines" USING btree ("grn_id","po_line_id");--> statement-breakpoint
CREATE INDEX "grn_lines_po_line_all" ON "grn_lines" USING btree ("tenant_id","po_line_id");--> statement-breakpoint
CREATE INDEX "grns_po" ON "grns" USING btree ("tenant_id","po_id");--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_return_lines_no" ON "purchase_return_lines" USING btree ("return_id","line_no");--> statement-breakpoint
CREATE INDEX "purchase_return_lines_po_line" ON "purchase_return_lines" USING btree ("tenant_id","po_line_id");--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_returns_one_per_grn" ON "purchase_returns" USING btree ("grn_id");--> statement-breakpoint
CREATE INDEX "purchase_returns_po" ON "purchase_returns" USING btree ("tenant_id","po_id");--> statement-breakpoint
ALTER TABLE "mr_lines" ADD CONSTRAINT "mr_lines_parent_fk" FOREIGN KEY ("tenant_id","parent_line_id") REFERENCES "public"."mr_lines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mr_lines_parent" ON "mr_lines" USING btree ("tenant_id","parent_line_id");