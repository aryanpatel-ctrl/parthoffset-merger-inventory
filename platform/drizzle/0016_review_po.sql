CREATE TABLE "po_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"po_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"item_id" uuid NOT NULL,
	"mr_line_id" uuid,
	"rfq_line_id" uuid,
	"quantity" numeric(18, 3) NOT NULL,
	"uom" text NOT NULL,
	"quantity_stock" numeric(18, 3) NOT NULL,
	"rate" numeric(18, 4) NOT NULL,
	"rate_locked" boolean DEFAULT false NOT NULL,
	"discount_percent" numeric(5, 2) DEFAULT '0' NOT NULL,
	"gst_percent" numeric(5, 2) NOT NULL,
	"taxable_amount" numeric(18, 2) NOT NULL,
	"gst_amount" numeric(18, 2) NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"received_stock" numeric(18, 3) DEFAULT '0' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	CONSTRAINT "po_lines_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "purchase_orders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"source" text NOT NULL,
	"review_id" uuid,
	"rfq_id" uuid,
	"payment_terms" text NOT NULL,
	"terms_locked" boolean DEFAULT false NOT NULL,
	"delivery_date" date,
	"mode_of_transport" text,
	"remarks" text,
	"is_inter_state" boolean NOT NULL,
	"discount_percent" numeric(5, 2) DEFAULT '0' NOT NULL,
	"freight_charges" numeric(18, 2) DEFAULT '0' NOT NULL,
	"packing_charges" numeric(18, 2) DEFAULT '0' NOT NULL,
	"other_charges" numeric(18, 2) DEFAULT '0' NOT NULL,
	"taxable_amount" numeric(18, 2) NOT NULL,
	"cgst_amount" numeric(18, 2) NOT NULL,
	"sgst_amount" numeric(18, 2) NOT NULL,
	"igst_amount" numeric(18, 2) NOT NULL,
	"total_amount" numeric(18, 2) NOT NULL,
	"supplier_snapshot" jsonb,
	"company_snapshot" jsonb,
	"sent_at" timestamp with time zone,
	"sent_via" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_orders_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "quotation_reviews" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"rfq_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"comparison" jsonb NOT NULL,
	"sent_by" uuid,
	"sent_for_po_at" timestamp with time zone,
	"sent_for_po_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quotation_reviews_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "review_awards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"review_id" uuid NOT NULL,
	"rfq_line_id" uuid NOT NULL,
	"quote_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"awarded_by" uuid,
	"awarded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "po_lines" ADD CONSTRAINT "po_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "po_lines" ADD CONSTRAINT "po_lines_po_fk" FOREIGN KEY ("tenant_id","po_id") REFERENCES "public"."purchase_orders"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "po_lines" ADD CONSTRAINT "po_lines_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "po_lines" ADD CONSTRAINT "po_lines_mr_line_fk" FOREIGN KEY ("tenant_id","mr_line_id") REFERENCES "public"."mr_lines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_reviews" ADD CONSTRAINT "quotation_reviews_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_reviews" ADD CONSTRAINT "quotation_reviews_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_reviews" ADD CONSTRAINT "quotation_reviews_rfq_fk" FOREIGN KEY ("tenant_id","rfq_id") REFERENCES "public"."rfqs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_awards" ADD CONSTRAINT "review_awards_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_awards" ADD CONSTRAINT "review_awards_review_fk" FOREIGN KEY ("tenant_id","review_id") REFERENCES "public"."quotation_reviews"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_awards" ADD CONSTRAINT "review_awards_quote_fk" FOREIGN KEY ("tenant_id","quote_id") REFERENCES "public"."quotes"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "po_lines_no" ON "po_lines" USING btree ("po_id","line_no");--> statement-breakpoint
CREATE INDEX "po_lines_mr_line" ON "po_lines" USING btree ("tenant_id","mr_line_id");--> statement-breakpoint
CREATE INDEX "purchase_orders_supplier" ON "purchase_orders" USING btree ("tenant_id","supplier_id");--> statement-breakpoint
CREATE UNIQUE INDEX "review_awards_line_supplier" ON "review_awards" USING btree ("review_id","rfq_line_id","supplier_id");