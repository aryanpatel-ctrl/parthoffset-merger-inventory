CREATE TABLE "gate_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"po_id" uuid,
	"supplier_id" uuid,
	"supplier_name" text NOT NULL,
	"supplier_snapshot" jsonb,
	"gate_in_at" timestamp with time zone NOT NULL,
	"vehicle_no" text,
	"driver_name" text,
	"driver_phone" text,
	"transporter_name" text,
	"lr_no" text,
	"challan_no" text,
	"challan_date" date,
	"supplier_invoice_no" text,
	"supplier_invoice_date" date,
	"packages" integer,
	"unordered" boolean NOT NULL,
	"grn_id" uuid,
	"return_reason" text,
	"returned_at" timestamp with time zone,
	"returned_by" uuid,
	"remarks" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gate_entries_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "gate_entries_packages" CHECK ("gate_entries"."packages" is null or "gate_entries"."packages" >= 0)
);
--> statement-breakpoint
CREATE TABLE "gate_entry_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"gate_entry_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"po_line_id" uuid,
	"item_name" text NOT NULL,
	"uom" text,
	"challan_quantity" numeric(18, 3) NOT NULL,
	CONSTRAINT "gate_entry_lines_quantity" CHECK ("gate_entry_lines"."challan_quantity" >= 0)
);
--> statement-breakpoint
CREATE TABLE "material_issue_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"mr_line_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"storage_location_id" uuid,
	"batch" text,
	"remarks" text,
	CONSTRAINT "material_issue_lines_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "material_issue_lines_quantity" CHECK ("material_issue_lines"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "material_issue_lots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"line_id" uuid NOT NULL,
	"storage_location_id" uuid NOT NULL,
	"batch" text DEFAULT '' NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"value" numeric(18, 4) NOT NULL,
	"material_doc_id" uuid NOT NULL,
	CONSTRAINT "material_issue_lots_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "material_issue_returns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"line_id" uuid NOT NULL,
	"return_no" integer NOT NULL,
	"return_date" date NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"return_to" text NOT NULL,
	"reason" text NOT NULL,
	"material_doc_id" uuid NOT NULL,
	"returned_by" uuid,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" uuid,
	"cancel_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "material_issue_returns_quantity" CHECK ("material_issue_returns"."quantity" > 0),
	CONSTRAINT "material_issue_returns_to" CHECK ("material_issue_returns"."return_to" in ('stock', 'quarantine'))
);
--> statement-breakpoint
CREATE TABLE "material_issues" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"mr_id" uuid NOT NULL,
	"issue_date" date NOT NULL,
	"issued_to" uuid NOT NULL,
	"operator_id" uuid,
	"department_id" uuid,
	"remarks" text,
	"posted_doc_id" uuid,
	"issued_at" timestamp with time zone,
	"issued_by" uuid,
	"reversal_doc_id" uuid,
	"deleted_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "material_issues_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "stock_transfer_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"transfer_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"item_id" uuid NOT NULL,
	"storage_location_id" uuid NOT NULL,
	"batch" text DEFAULT '' NOT NULL,
	"stock_type" text NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"remarks" text,
	CONSTRAINT "stock_transfer_lines_quantity" CHECK ("stock_transfer_lines"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "stock_transfers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"from_location_id" uuid,
	"to_location_id" uuid,
	"transfer_date" date NOT NULL,
	"reason" text,
	"posted_doc_id" uuid,
	"posted_by" uuid,
	"posted_at" timestamp with time zone,
	"reversal_doc_id" uuid,
	"deleted_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_transfers_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "stock_transfers_purpose" CHECK ("stock_transfers"."purpose" in ('putaway', 'transfer', 'release_from_quarantine', 'scrap'))
);
--> statement-breakpoint
ALTER TABLE "stored_files" DROP CONSTRAINT "stored_files_owner_type";--> statement-breakpoint
DROP INDEX "grn_inspections_one_per_grn";--> statement-breakpoint
DROP INDEX "debit_notes_one_per_return";--> statement-breakpoint
DROP INDEX "grn_inspection_lines_line";--> statement-breakpoint
ALTER TABLE "grn_inspections" ALTER COLUMN "material_doc_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "debit_notes" ADD COLUMN "remarks" text;--> statement-breakpoint
ALTER TABLE "debit_notes" ADD COLUMN "dispute_reason" text;--> statement-breakpoint
ALTER TABLE "debit_notes" ADD COLUMN "disputed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "debit_notes" ADD COLUMN "disputed_by" uuid;--> statement-breakpoint
ALTER TABLE "debit_notes" ADD COLUMN "cancelled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "grn_inspections" ADD COLUMN "round" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "grns" ADD COLUMN "gate_entry_id" uuid;--> statement-breakpoint
ALTER TABLE "grns" ADD COLUMN "posted_doc_id" uuid;--> statement-breakpoint
ALTER TABLE "grns" ADD COLUMN "posted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "grns" ADD COLUMN "posted_by" uuid;--> statement-breakpoint
ALTER TABLE "grns" ADD COLUMN "qc_round" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "stored_files" ADD COLUMN "staged_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "gate_entries" ADD CONSTRAINT "gate_entries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gate_entries" ADD CONSTRAINT "gate_entries_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gate_entries" ADD CONSTRAINT "gate_entries_po_fk" FOREIGN KEY ("tenant_id","po_id") REFERENCES "public"."purchase_orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gate_entries" ADD CONSTRAINT "gate_entries_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gate_entries" ADD CONSTRAINT "gate_entries_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gate_entries" ADD CONSTRAINT "gate_entries_grn_fk" FOREIGN KEY ("tenant_id","grn_id") REFERENCES "public"."grns"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gate_entry_lines" ADD CONSTRAINT "gate_entry_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gate_entry_lines" ADD CONSTRAINT "gate_entry_lines_entry_fk" FOREIGN KEY ("tenant_id","gate_entry_id") REFERENCES "public"."gate_entries"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gate_entry_lines" ADD CONSTRAINT "gate_entry_lines_po_line_fk" FOREIGN KEY ("tenant_id","po_line_id") REFERENCES "public"."po_lines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_issue_lines" ADD CONSTRAINT "material_issue_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_issue_lines" ADD CONSTRAINT "material_issue_lines_issue_fk" FOREIGN KEY ("tenant_id","issue_id") REFERENCES "public"."material_issues"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_issue_lines" ADD CONSTRAINT "material_issue_lines_mr_line_fk" FOREIGN KEY ("tenant_id","mr_line_id") REFERENCES "public"."mr_lines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_issue_lines" ADD CONSTRAINT "material_issue_lines_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_issue_lines" ADD CONSTRAINT "material_issue_lines_location_fk" FOREIGN KEY ("tenant_id","storage_location_id") REFERENCES "public"."storage_locations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_issue_lots" ADD CONSTRAINT "material_issue_lots_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_issue_lots" ADD CONSTRAINT "material_issue_lots_line_fk" FOREIGN KEY ("tenant_id","line_id") REFERENCES "public"."material_issue_lines"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_issue_lots" ADD CONSTRAINT "material_issue_lots_location_fk" FOREIGN KEY ("tenant_id","storage_location_id") REFERENCES "public"."storage_locations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_issue_lots" ADD CONSTRAINT "material_issue_lots_doc_fk" FOREIGN KEY ("tenant_id","material_doc_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_issue_returns" ADD CONSTRAINT "material_issue_returns_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_issue_returns" ADD CONSTRAINT "material_issue_returns_issue_fk" FOREIGN KEY ("tenant_id","issue_id") REFERENCES "public"."material_issues"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_issue_returns" ADD CONSTRAINT "material_issue_returns_line_fk" FOREIGN KEY ("tenant_id","line_id") REFERENCES "public"."material_issue_lines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_issue_returns" ADD CONSTRAINT "material_issue_returns_doc_fk" FOREIGN KEY ("tenant_id","material_doc_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_issues" ADD CONSTRAINT "material_issues_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_issues" ADD CONSTRAINT "material_issues_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_issues" ADD CONSTRAINT "material_issues_mr_fk" FOREIGN KEY ("tenant_id","mr_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_issues" ADD CONSTRAINT "material_issues_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_issues" ADD CONSTRAINT "material_issues_department_fk" FOREIGN KEY ("tenant_id","department_id") REFERENCES "public"."departments"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_issues" ADD CONSTRAINT "material_issues_posted_fk" FOREIGN KEY ("tenant_id","posted_doc_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_issues" ADD CONSTRAINT "material_issues_reversal_fk" FOREIGN KEY ("tenant_id","reversal_doc_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_transfer_fk" FOREIGN KEY ("tenant_id","transfer_id") REFERENCES "public"."stock_transfers"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_location_fk" FOREIGN KEY ("tenant_id","storage_location_id") REFERENCES "public"."storage_locations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_from_fk" FOREIGN KEY ("tenant_id","from_location_id") REFERENCES "public"."storage_locations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_to_fk" FOREIGN KEY ("tenant_id","to_location_id") REFERENCES "public"."storage_locations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_posted_fk" FOREIGN KEY ("tenant_id","posted_doc_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_reversal_fk" FOREIGN KEY ("tenant_id","reversal_doc_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "gate_entries_list" ON "gate_entries" USING btree ("tenant_id","gate_in_at");--> statement-breakpoint
CREATE INDEX "gate_entries_po" ON "gate_entries" USING btree ("tenant_id","po_id");--> statement-breakpoint
CREATE UNIQUE INDEX "gate_entry_lines_no" ON "gate_entry_lines" USING btree ("gate_entry_id","line_no");--> statement-breakpoint
CREATE UNIQUE INDEX "material_issue_lines_no" ON "material_issue_lines" USING btree ("issue_id","line_no");--> statement-breakpoint
CREATE INDEX "material_issue_lots_line" ON "material_issue_lots" USING btree ("tenant_id","line_id");--> statement-breakpoint
CREATE UNIQUE INDEX "material_issue_returns_no" ON "material_issue_returns" USING btree ("issue_id","return_no");--> statement-breakpoint
CREATE INDEX "material_issues_list" ON "material_issues" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "material_issues_mr" ON "material_issues" USING btree ("tenant_id","mr_id");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_transfer_lines_no" ON "stock_transfer_lines" USING btree ("transfer_id","line_no");--> statement-breakpoint
CREATE INDEX "stock_transfers_list" ON "stock_transfers" USING btree ("tenant_id","created_at");--> statement-breakpoint
ALTER TABLE "grns" ADD CONSTRAINT "grns_gate_entry_fk" FOREIGN KEY ("tenant_id","gate_entry_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grns" ADD CONSTRAINT "grns_posted_doc_fk" FOREIGN KEY ("tenant_id","posted_doc_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "grn_inspections_one_per_round" ON "grn_inspections" USING btree ("grn_id","round");--> statement-breakpoint
CREATE INDEX "grns_gate_entry" ON "grns" USING btree ("tenant_id","gate_entry_id");--> statement-breakpoint
CREATE INDEX "stored_files_staged" ON "stored_files" USING btree ("staged_until") WHERE "stored_files"."owner_type" = 'staged' and "stored_files"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "debit_notes_one_per_return" ON "debit_notes" USING btree ("return_id") WHERE "debit_notes"."cancelled_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "grn_inspection_lines_line" ON "grn_inspection_lines" USING btree ("inspection_id","grn_line_id");--> statement-breakpoint
ALTER TABLE "stored_files" ADD CONSTRAINT "stored_files_staged_until" CHECK (("stored_files"."owner_type" = 'staged') = ("stored_files"."staged_until" is not null));--> statement-breakpoint
ALTER TABLE "stored_files" ADD CONSTRAINT "stored_files_owner_type" CHECK ("stored_files"."owner_type" in ('document', 'company', 'staged'));