-- Scrap as stock (the architecture flow: scrap declaration, scrap location stock, scrap ledger, scrap sale). A Scrap
-- Note puts scrap by weight into the plant's scrap yard (a work order's waste, or scrap from elsewhere); a Scrap Sale
-- takes it out to a buyer. Both post through the stock ledger (scrap_receipt, scrap_sale)
INSERT INTO "meta"."doc_type_statuses" (doc_type, status) VALUES ('SCN', 'posted'), ('SCN', 'cancelled'), ('SCS', 'posted'), ('SCS', 'cancelled') ON CONFLICT DO NOTHING;
--> statement-breakpoint
CREATE TABLE "scrap_notes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"wo_id" uuid,
	"item_id" uuid NOT NULL,
	"note_date" date NOT NULL,
	"quantity" numeric(14, 3) NOT NULL,
	"estimated_qty" numeric(14, 3),
	"note" text,
	"material_doc_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scrap_notes_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "scrap_notes_quantity" CHECK ("scrap_notes"."quantity" > 0 and ("scrap_notes"."estimated_qty" is null or "scrap_notes"."estimated_qty" >= 0) and ("scrap_notes"."note" is null or length("scrap_notes"."note") <= 500))
);
--> statement-breakpoint
CREATE TABLE "scrap_sales" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"buyer" text NOT NULL,
	"sale_date" date NOT NULL,
	"quantity" numeric(14, 3) NOT NULL,
	"rate" numeric(18, 4) DEFAULT '0' NOT NULL,
	"vehicle_no" text,
	"note" text,
	"material_doc_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scrap_sales_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "scrap_sales_quantity" CHECK ("scrap_sales"."quantity" > 0 and "scrap_sales"."rate" >= 0 and length(btrim("scrap_sales"."buyer")) between 1 and 200 and ("scrap_sales"."note" is null or length("scrap_sales"."note") <= 500))
);
--> statement-breakpoint
ALTER TABLE "scrap_notes" ADD CONSTRAINT "scrap_notes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "scrap_notes" ADD CONSTRAINT "scrap_notes_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "scrap_notes" ADD CONSTRAINT "scrap_notes_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "scrap_notes" ADD CONSTRAINT "scrap_notes_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "scrap_sales" ADD CONSTRAINT "scrap_sales_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "scrap_sales" ADD CONSTRAINT "scrap_sales_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "scrap_sales" ADD CONSTRAINT "scrap_sales_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "scrap_sales" ADD CONSTRAINT "scrap_sales_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "scrap_notes" ADD CONSTRAINT "scrap_notes_wo_fk" FOREIGN KEY ("tenant_id","wo_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "scrap_notes_plant_fk_idx" ON "scrap_notes" USING btree ("tenant_id","plant_id");
--> statement-breakpoint
CREATE INDEX "scrap_notes_wo_fk_idx" ON "scrap_notes" USING btree ("tenant_id","wo_id");
--> statement-breakpoint
CREATE INDEX "scrap_notes_item_fk_idx" ON "scrap_notes" USING btree ("tenant_id","item_id");
--> statement-breakpoint
CREATE INDEX "scrap_sales_plant_fk_idx" ON "scrap_sales" USING btree ("tenant_id","plant_id");
--> statement-breakpoint
CREATE INDEX "scrap_sales_item_fk_idx" ON "scrap_sales" USING btree ("tenant_id","item_id");
--> statement-breakpoint
ALTER TABLE "scrap_notes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "scrap_notes" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "scrap_notes" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "scrap_sales" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "scrap_sales" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "scrap_sales" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
