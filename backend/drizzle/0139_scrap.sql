-- Manufacturing: scrap as stock (ERPNext: the Manufacture entry's scrap items into the scrap warehouse, the finished
-- good's cost less the scrap's value). A receipt posts its steps' waste, by weight, into the scrap yard; a Scrap Sale
-- sells it
ALTER TABLE "production_receipts" ADD COLUMN "scrap_kg" numeric(14, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "production_receipts" ADD COLUMN "scrap_counted_kg" numeric(14, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "production_receipts" ADD COLUMN "scrap_value" numeric(18, 4) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "production_receipts" ADD COLUMN "scrap_doc_id" uuid;--> statement-breakpoint
ALTER TABLE "production_receipts" ADD COLUMN "scrap_credit" numeric(18, 4) DEFAULT '0' NOT NULL;--> statement-breakpoint
CREATE TABLE "scrap_sales" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"buyer" text NOT NULL,
	"sale_date" date NOT NULL,
	"vehicle_no" text,
	"note" text,
	"material_doc_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scrap_sales_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "scrap_sale_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"sale_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"item_id" uuid NOT NULL,
	"quantity" numeric(14, 3) NOT NULL,
	"rate" numeric(18, 4) NOT NULL,
	"book_value" numeric(18, 4) DEFAULT '0' NOT NULL,
	CONSTRAINT "scrap_sale_lines_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "scrap_sale_lines_quantity" CHECK ("scrap_sale_lines"."quantity" > 0 and "scrap_sale_lines"."rate" >= 0)
);
--> statement-breakpoint
ALTER TABLE "scrap_sales" ADD CONSTRAINT "scrap_sales_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scrap_sales" ADD CONSTRAINT "scrap_sales_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scrap_sales" ADD CONSTRAINT "scrap_sales_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scrap_sale_lines" ADD CONSTRAINT "scrap_sale_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scrap_sale_lines" ADD CONSTRAINT "scrap_sale_lines_sale_fk" FOREIGN KEY ("tenant_id","sale_id") REFERENCES "public"."scrap_sales"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scrap_sale_lines" ADD CONSTRAINT "scrap_sale_lines_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "scrap_sales_plant" ON "scrap_sales" USING btree ("tenant_id","plant_id","sale_date");--> statement-breakpoint
CREATE INDEX "scrap_sale_lines_sale" ON "scrap_sale_lines" USING btree ("tenant_id","sale_id");--> statement-breakpoint
ALTER TABLE "scrap_sales" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "scrap_sales" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "scrap_sales" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "scrap_sale_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "scrap_sale_lines" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "scrap_sale_lines" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
