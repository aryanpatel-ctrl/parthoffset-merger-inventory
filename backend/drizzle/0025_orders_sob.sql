CREATE TABLE "order_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"name" text NOT NULL,
	"quantity" integer NOT NULL,
	"mfg_date" date,
	"exp_date" date,
	"duration" text,
	CONSTRAINT "order_batches_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "order_batches_quantity" CHECK ("order_batches"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "orders_received" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"order_date" date NOT NULL,
	"order_mode_id" uuid NOT NULL,
	"po_no" text,
	"po_date" date,
	"client_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"paper_type_id" uuid,
	"gsm" integer NOT NULL,
	"rate" numeric(18, 2),
	"quantity" integer NOT NULL,
	"batch_required" boolean DEFAULT false NOT NULL,
	"batch_mode" text DEFAULT 'auto' NOT NULL,
	"delivery_client_id" uuid,
	"delivery_address_id" uuid,
	"delivery_address" text,
	"consignee_name" text,
	"consignee_address" text,
	"consignee_gstin" text,
	"artwork_kind" text DEFAULT 'new' NOT NULL,
	"artwork_number" text,
	"etc_days" integer DEFAULT 15 NOT NULL,
	"extra_notes" text,
	"cancel_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_received_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "orders_received_quantity" CHECK ("orders_received"."quantity" > 0),
	CONSTRAINT "orders_received_etc" CHECK ("orders_received"."etc_days" between 1 and 99)
);
--> statement-breakpoint
CREATE TABLE "process_options" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"needs_plate" boolean DEFAULT false NOT NULL,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "process_options_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "sales_order_bookings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"size_in_mm" text,
	"box_style" text,
	"process_side" text,
	"reference_id" text,
	"front" jsonb NOT NULL,
	"back" jsonb NOT NULL,
	"die_cut" boolean DEFAULT false NOT NULL,
	"emboss" boolean DEFAULT false NOT NULL,
	"die_cut_emboss" boolean DEFAULT false NOT NULL,
	"cutting" boolean DEFAULT false NOT NULL,
	"folding" boolean DEFAULT false NOT NULL,
	"binding_id" uuid,
	"pesting_id" uuid,
	"back_to_back_pesting" boolean DEFAULT false NOT NULL,
	"window_pesting" boolean DEFAULT false NOT NULL,
	"comment" text,
	"completed_at" timestamp with time zone,
	"cancel_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_order_bookings_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "order_batches" ADD CONSTRAINT "order_batches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_batches" ADD CONSTRAINT "order_batches_order_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."orders_received"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders_received" ADD CONSTRAINT "orders_received_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders_received" ADD CONSTRAINT "orders_received_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders_received" ADD CONSTRAINT "orders_received_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders_received" ADD CONSTRAINT "orders_received_mode_fk" FOREIGN KEY ("tenant_id","order_mode_id") REFERENCES "public"."order_modes"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders_received" ADD CONSTRAINT "orders_received_client_fk" FOREIGN KEY ("tenant_id","client_id") REFERENCES "public"."clients"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders_received" ADD CONSTRAINT "orders_received_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders_received" ADD CONSTRAINT "orders_received_category_fk" FOREIGN KEY ("tenant_id","category_id") REFERENCES "public"."categories"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders_received" ADD CONSTRAINT "orders_received_paper_type_fk" FOREIGN KEY ("tenant_id","paper_type_id") REFERENCES "public"."paper_types"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders_received" ADD CONSTRAINT "orders_received_delivery_client_fk" FOREIGN KEY ("tenant_id","delivery_client_id") REFERENCES "public"."clients"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders_received" ADD CONSTRAINT "orders_received_delivery_address_fk" FOREIGN KEY ("tenant_id","delivery_address_id") REFERENCES "public"."client_addresses"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_options" ADD CONSTRAINT "process_options_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_order_bookings" ADD CONSTRAINT "sales_order_bookings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_order_bookings" ADD CONSTRAINT "sales_order_bookings_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_order_bookings" ADD CONSTRAINT "sales_order_bookings_order_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."orders_received"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_order_bookings" ADD CONSTRAINT "sales_order_bookings_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_order_bookings" ADD CONSTRAINT "sales_order_bookings_binding_fk" FOREIGN KEY ("tenant_id","binding_id") REFERENCES "public"."process_options"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_order_bookings" ADD CONSTRAINT "sales_order_bookings_pesting_fk" FOREIGN KEY ("tenant_id","pesting_id") REFERENCES "public"."process_options"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "order_batches_name" ON "order_batches" USING btree ("order_id",lower("name"));--> statement-breakpoint
CREATE INDEX "orders_received_client" ON "orders_received" USING btree ("tenant_id","client_id");--> statement-breakpoint
CREATE INDEX "orders_received_artwork" ON "orders_received" USING btree ("tenant_id","artwork_number");--> statement-breakpoint
CREATE UNIQUE INDEX "process_options_tenant_kind_name" ON "process_options" USING btree ("tenant_id","kind",lower("name"));--> statement-breakpoint
CREATE INDEX "sales_order_bookings_order" ON "sales_order_bookings" USING btree ("tenant_id","order_id");