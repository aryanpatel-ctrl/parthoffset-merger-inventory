CREATE TABLE "dispatch_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"dispatch_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"order_id" uuid NOT NULL,
	"sob_id" uuid,
	"batch_id" uuid,
	"batch_name" text,
	"product_name" text NOT NULL,
	"quantity" integer NOT NULL,
	"ordered" integer NOT NULL,
	"produced" integer NOT NULL,
	"already_dispatched" integer NOT NULL,
	"balance" integer NOT NULL,
	"line_status" text NOT NULL,
	CONSTRAINT "dispatch_lines_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "dispatch_lines_quantity" CHECK ("dispatch_lines"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "dispatches" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"challan_no" text NOT NULL,
	"challan_date" date NOT NULL,
	"dispatch_type" text DEFAULT 'standard' NOT NULL,
	"client_id" uuid NOT NULL,
	"po_no" text,
	"ship_to_address" text,
	"transporter" text,
	"lr_docket_no" text,
	"vehicle_no" text,
	"e_way_bill_no" text,
	"boxes_count" integer DEFAULT 0 NOT NULL,
	"gross_weight" numeric(14, 3) DEFAULT '0' NOT NULL,
	"figures_at" timestamp with time zone DEFAULT now() NOT NULL,
	"dispatched_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dispatches_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "dispatches_boxes" CHECK ("dispatches"."boxes_count" >= 0),
	CONSTRAINT "dispatches_gross_weight" CHECK ("dispatches"."gross_weight" >= 0)
);
--> statement-breakpoint
CREATE TABLE "shipping_labels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"dispatch_id" uuid,
	"dispatch_line_id" uuid,
	"company_name" text NOT NULL,
	"sender_company_name" text NOT NULL,
	"contact" text,
	"product_name" text NOT NULL,
	"packing" text NOT NULL,
	"quantity" integer NOT NULL,
	"nos" integer,
	"bundle" integer,
	"shipper_dimension" text,
	"net_wt" text,
	"gross_wt" text,
	"shipping_address" text NOT NULL,
	"delivery_at_type" text,
	"consignee_name" text,
	"consignee_address" text,
	"consignee_gst" text,
	"billing_address" text NOT NULL,
	"total_boxes" integer NOT NULL,
	"partial_shipper_handling" text,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shipping_labels_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "shipping_labels_boxes" CHECK ("shipping_labels"."total_boxes" >= 1),
	CONSTRAINT "shipping_labels_quantity" CHECK ("shipping_labels"."quantity" > 0),
	CONSTRAINT "shipping_labels_nos_bundle" CHECK (("shipping_labels"."nos" is null and "shipping_labels"."bundle" is null) or ("shipping_labels"."nos" >= 1 and "shipping_labels"."bundle" >= 1))
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid,
	"event_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"kind" text NOT NULL,
	"message" text NOT NULL,
	"actor" text,
	"doc_type" text,
	"doc_id" uuid,
	"doc_number" text,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notifications_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "dispatch_lines" ADD CONSTRAINT "dispatch_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch_lines" ADD CONSTRAINT "dispatch_lines_dispatch_fk" FOREIGN KEY ("tenant_id","dispatch_id") REFERENCES "public"."dispatches"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch_lines" ADD CONSTRAINT "dispatch_lines_order_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."orders_received"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch_lines" ADD CONSTRAINT "dispatch_lines_sob_fk" FOREIGN KEY ("tenant_id","sob_id") REFERENCES "public"."sales_order_bookings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatch_lines" ADD CONSTRAINT "dispatch_lines_batch_fk" FOREIGN KEY ("tenant_id","batch_id") REFERENCES "public"."order_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatches" ADD CONSTRAINT "dispatches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatches" ADD CONSTRAINT "dispatches_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatches" ADD CONSTRAINT "dispatches_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatches" ADD CONSTRAINT "dispatches_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dispatches" ADD CONSTRAINT "dispatches_client_fk" FOREIGN KEY ("tenant_id","client_id") REFERENCES "public"."clients"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_labels" ADD CONSTRAINT "shipping_labels_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_labels" ADD CONSTRAINT "shipping_labels_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_labels" ADD CONSTRAINT "shipping_labels_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_labels" ADD CONSTRAINT "shipping_labels_dispatch_fk" FOREIGN KEY ("tenant_id","dispatch_id") REFERENCES "public"."dispatches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipping_labels" ADD CONSTRAINT "shipping_labels_dispatch_line_fk" FOREIGN KEY ("tenant_id","dispatch_line_id") REFERENCES "public"."dispatch_lines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_doc_fk" FOREIGN KEY ("tenant_id","doc_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "dispatch_lines_order_batch" ON "dispatch_lines" USING btree ("dispatch_id","order_id","batch_id");--> statement-breakpoint
CREATE INDEX "dispatch_lines_order" ON "dispatch_lines" USING btree ("tenant_id","order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "dispatches_challan" ON "dispatches" USING btree ("tenant_id","company_id",lower("challan_no")) WHERE "dispatches"."cancelled_at" is null;--> statement-breakpoint
CREATE INDEX "dispatches_client" ON "dispatches" USING btree ("tenant_id","client_id");--> statement-breakpoint
CREATE INDEX "shipping_labels_created" ON "shipping_labels" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "shipping_labels_dispatch" ON "shipping_labels" USING btree ("tenant_id","dispatch_id");--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_event_user" ON "notifications" USING btree ("tenant_id","event_id",coalesce("user_id", '00000000-0000-0000-0000-000000000000'::uuid));--> statement-breakpoint
CREATE INDEX "notifications_inbox" ON "notifications" USING btree ("tenant_id","user_id","created_at");--> statement-breakpoint
CREATE INDEX "notifications_unread" ON "notifications" USING btree ("tenant_id","user_id") WHERE "notifications"."read_at" is null;--> statement-breakpoint
CREATE INDEX "orders_received_date" ON "orders_received" USING btree ("tenant_id","order_date");