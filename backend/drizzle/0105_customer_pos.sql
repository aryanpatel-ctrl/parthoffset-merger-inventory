CREATE TABLE "customer_po_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"po_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"product_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"rate" numeric(18, 4),
	"delivery_date" date,
	"order_id" uuid,
	CONSTRAINT "customer_po_lines_quantity" CHECK ("customer_po_lines"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "customer_pos" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"order_mode_id" uuid NOT NULL,
	"po_no" text NOT NULL,
	"po_date" date,
	"requested_delivery" date,
	"notes" text,
	"cancel_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_pos_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "orders_received" ADD COLUMN "customer_po_id" uuid;--> statement-breakpoint
ALTER TABLE "customer_po_lines" ADD CONSTRAINT "customer_po_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_po_lines" ADD CONSTRAINT "customer_po_lines_po_fk" FOREIGN KEY ("tenant_id","po_id") REFERENCES "public"."customer_pos"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_po_lines" ADD CONSTRAINT "customer_po_lines_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_po_lines" ADD CONSTRAINT "customer_po_lines_order_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."orders_received"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_pos" ADD CONSTRAINT "customer_pos_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_pos" ADD CONSTRAINT "customer_pos_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_pos" ADD CONSTRAINT "customer_pos_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_pos" ADD CONSTRAINT "customer_pos_client_fk" FOREIGN KEY ("tenant_id","client_id") REFERENCES "public"."clients"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_pos" ADD CONSTRAINT "customer_pos_mode_fk" FOREIGN KEY ("tenant_id","order_mode_id") REFERENCES "public"."order_modes"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "customer_po_lines_no" ON "customer_po_lines" USING btree ("po_id","line_no");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_po_lines_order" ON "customer_po_lines" USING btree ("tenant_id","order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "customer_pos_client_po" ON "customer_pos" USING btree ("tenant_id","client_id",lower(btrim("po_no")));--> statement-breakpoint
ALTER TABLE "orders_received" ADD CONSTRAINT "orders_received_customer_po_fk" FOREIGN KEY ("tenant_id","customer_po_id") REFERENCES "public"."customer_pos"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_pos" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customer_pos" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "customer_pos"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "customer_po_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customer_po_lines" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "customer_po_lines"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
