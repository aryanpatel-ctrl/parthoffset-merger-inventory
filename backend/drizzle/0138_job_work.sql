-- Manufacturing: job work (backend/docs/manufacturing-erp-flow.md section 5; GST Rule 55 delivery challan, section 143
-- return within a year, ITC-04): a Job Work Challan sends a job's work in process to a job worker for an outside step;
-- its inwards bring it back (and what was used up there) as that step's entries
CREATE TABLE "job_work_challans" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"opc_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"challan_date" date NOT NULL,
	"due_back" date NOT NULL,
	"vehicle_no" text,
	"note" text,
	"material_doc_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_work_challans_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "job_work_challan_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"challan_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"item_id" uuid NOT NULL,
	"batch" text DEFAULT '' NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"value" numeric(18, 4) DEFAULT '0' NOT NULL,
	"description" text,
	CONSTRAINT "job_work_challan_lines_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "job_work_challan_lines_quantity" CHECK ("job_work_challan_lines"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "job_work_inwards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"challan_id" uuid NOT NULL,
	"inward_no" integer NOT NULL,
	"inward_date" date NOT NULL,
	"supplier_doc_no" text,
	"lines" jsonb NOT NULL,
	"row_id" uuid,
	"back_doc_id" uuid,
	"used_doc_id" uuid,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_work_inwards_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "job_work_challans" ADD CONSTRAINT "job_work_challans_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_work_challans" ADD CONSTRAINT "job_work_challans_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_work_challans" ADD CONSTRAINT "job_work_challans_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_work_challans" ADD CONSTRAINT "job_work_challans_opc_fk" FOREIGN KEY ("tenant_id","opc_id") REFERENCES "public"."operation_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_work_challans" ADD CONSTRAINT "job_work_challans_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_work_challan_lines" ADD CONSTRAINT "job_work_challan_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_work_challan_lines" ADD CONSTRAINT "job_work_challan_lines_challan_fk" FOREIGN KEY ("tenant_id","challan_id") REFERENCES "public"."job_work_challans"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_work_challan_lines" ADD CONSTRAINT "job_work_challan_lines_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_work_inwards" ADD CONSTRAINT "job_work_inwards_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_work_inwards" ADD CONSTRAINT "job_work_inwards_challan_fk" FOREIGN KEY ("tenant_id","challan_id") REFERENCES "public"."job_work_challans"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_work_inwards" ADD CONSTRAINT "job_work_inwards_row_fk" FOREIGN KEY ("tenant_id","row_id") REFERENCES "public"."operation_card_rows"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_work_challans_card" ON "job_work_challans" USING btree ("tenant_id","card_id");--> statement-breakpoint
CREATE INDEX "job_work_challans_supplier" ON "job_work_challans" USING btree ("tenant_id","supplier_id","challan_date");--> statement-breakpoint
CREATE INDEX "job_work_challan_lines_challan" ON "job_work_challan_lines" USING btree ("tenant_id","challan_id");--> statement-breakpoint
CREATE UNIQUE INDEX "job_work_inwards_no" ON "job_work_inwards" USING btree ("tenant_id","challan_id","inward_no");--> statement-breakpoint
ALTER TABLE "job_work_challans" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_work_challans" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_work_challans" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "job_work_challan_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_work_challan_lines" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_work_challan_lines" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "job_work_inwards" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_work_inwards" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_work_inwards" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
