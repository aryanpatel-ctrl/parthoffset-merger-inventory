-- Manufacturing rebuild F5 (backend/docs/manufacturing-erp-flow.md): a Production Receipt (ERPNext: the Work Order's
-- Finish) takes the job's finished pieces into its finished goods store, using its work in process
CREATE TABLE "production_receipts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"receipt_date" date NOT NULL,
	"final" boolean DEFAULT false NOT NULL,
	"material_value" numeric(18, 4) DEFAULT '0' NOT NULL,
	"operating_cost" numeric(18, 4) DEFAULT '0' NOT NULL,
	"consumption_doc_id" uuid,
	"receipt_doc_id" uuid,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "production_receipts_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "production_receipts_values" CHECK ("production_receipts"."material_value" >= 0 and "production_receipts"."operating_cost" >= 0)
);
--> statement-breakpoint
ALTER TABLE "production_receipts" ADD CONSTRAINT "production_receipts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_receipts" ADD CONSTRAINT "production_receipts_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_receipts" ADD CONSTRAINT "production_receipts_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_receipts" ADD CONSTRAINT "production_receipts_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "production_receipts_card" ON "production_receipts" USING btree ("tenant_id","card_id");--> statement-breakpoint
ALTER TABLE "production_receipts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "production_receipts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "production_receipts" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE TABLE "production_receipt_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"receipt_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"sob_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"batch" text NOT NULL,
	"quantity" numeric(14, 3) NOT NULL,
	"value" numeric(18, 4) NOT NULL,
	CONSTRAINT "production_receipt_lines_quantity" CHECK ("production_receipt_lines"."quantity" > 0 and "production_receipt_lines"."value" >= 0)
);
--> statement-breakpoint
ALTER TABLE "production_receipt_lines" ADD CONSTRAINT "production_receipt_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_receipt_lines" ADD CONSTRAINT "production_receipt_lines_receipt_fk" FOREIGN KEY ("tenant_id","receipt_id") REFERENCES "public"."production_receipts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "production_receipt_lines_receipt" ON "production_receipt_lines" USING btree ("tenant_id","receipt_id");--> statement-breakpoint
CREATE INDEX "production_receipt_lines_order" ON "production_receipt_lines" USING btree ("tenant_id","order_id");--> statement-breakpoint
ALTER TABLE "production_receipt_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "production_receipt_lines" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "production_receipt_lines" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
