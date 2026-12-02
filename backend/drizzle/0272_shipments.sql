-- Shipment, as ERPNext (owner 2026-12-02; ERPNext: Shipment, Shipment Parcel, Shipment Delivery Note): goods or documents
-- sent by a courier or a parcel service
--   shipments            Pickup from (Company / Customer / Supplier, its address and contact), Delivery to (the same),
--                        Pickup Date with its Pickup from / to times, Shipment Type (Goods / Documents), Pickup Type
--                        (Pickup / Self delivery), Pallets, Description of Content, Value of Goods, Total Weight (kg,
--                        the parcels'), and the courier's details (Service Provider, Carrier, Carrier Service, AWB
--                        Number, Shipment ID, Shipment Amount, Tracking URL, Tracking Status and its info);
--                        a document (SHP-YYYY-####): draft → submitted → cancelled with a reason
--   shipment_parcels     its parcels: Length, Width, Height (cm), Weight (kg, more than 0), Count
--   shipment_dispatches  the dispatches it carries (ERPNext: Shipment Delivery Note), each once
CREATE TABLE "shipments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"pickup_from_type" text DEFAULT 'Company' NOT NULL,
	"pickup_company_id" uuid,
	"pickup_client_id" uuid,
	"pickup_supplier_id" uuid,
	"pickup_address" text NOT NULL,
	"pickup_contact" text,
	"delivery_to_type" text DEFAULT 'Customer' NOT NULL,
	"delivery_company_id" uuid,
	"delivery_client_id" uuid,
	"delivery_supplier_id" uuid,
	"delivery_address" text NOT NULL,
	"delivery_contact" text,
	"pickup_date" date NOT NULL,
	"pickup_from" time NOT NULL DEFAULT '09:00',
	"pickup_to" time NOT NULL DEFAULT '17:00',
	"shipment_type" text DEFAULT 'Goods' NOT NULL,
	"pickup_type" text DEFAULT 'Pickup' NOT NULL,
	"pallets" boolean DEFAULT false NOT NULL,
	"description_of_content" text NOT NULL,
	"value_of_goods" numeric(14, 2) DEFAULT 0 NOT NULL,
	"total_weight" numeric(14, 3) DEFAULT 0 NOT NULL,
	"service_provider" text,
	"carrier" text,
	"carrier_service" text,
	"awb_number" text,
	"shipment_ref" text,
	"shipment_amount" numeric(14, 2),
	"tracking_url" text,
	"tracking_status" text,
	"tracking_status_info" text,
	"submitted_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shipments_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "shipments_pickup_party" CHECK ("pickup_from_type" in ('Company', 'Customer', 'Supplier')
		and ("pickup_company_id" is null or "pickup_from_type" = 'Company') and ("pickup_client_id" is null or "pickup_from_type" = 'Customer') and ("pickup_supplier_id" is null or "pickup_from_type" = 'Supplier')),
	CONSTRAINT "shipments_delivery_party" CHECK ("delivery_to_type" in ('Company', 'Customer', 'Supplier')
		and ("delivery_company_id" is null or "delivery_to_type" = 'Company') and ("delivery_client_id" is null or "delivery_to_type" = 'Customer') and ("delivery_supplier_id" is null or "delivery_to_type" = 'Supplier')),
	CONSTRAINT "shipments_pickup_times" CHECK ("pickup_to" >= "pickup_from"),
	CONSTRAINT "shipments_shipment_type" CHECK ("shipment_type" in ('Goods', 'Documents')),
	CONSTRAINT "shipments_pickup_type" CHECK ("pickup_type" in ('Pickup', 'Self delivery')),
	CONSTRAINT "shipments_tracking_status" CHECK ("tracking_status" is null or "tracking_status" in ('In Progress', 'Delivered', 'Returned', 'Lost')),
	CONSTRAINT "shipments_amounts" CHECK ("value_of_goods" >= 0 and "total_weight" >= 0 and ("shipment_amount" is null or "shipment_amount" >= 0)),
	CONSTRAINT "shipments_texts" CHECK (length("pickup_address") <= 1000 and length("delivery_address") <= 1000 and length("description_of_content") between 1 and 1000)
);
--> statement-breakpoint
CREATE TABLE "shipment_parcels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"shipment_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"length" numeric(10, 2),
	"width" numeric(10, 2),
	"height" numeric(10, 2),
	"weight" numeric(10, 3) NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "shipment_parcels_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "shipment_parcels_line_no_positive" CHECK ("line_no" > 0),
	CONSTRAINT "shipment_parcels_weight" CHECK ("weight" > 0),
	CONSTRAINT "shipment_parcels_count" CHECK ("count" >= 1),
	CONSTRAINT "shipment_parcels_size" CHECK (("length" is null or "length" >= 0) and ("width" is null or "width" >= 0) and ("height" is null or "height" >= 0))
);
--> statement-breakpoint
CREATE TABLE "shipment_dispatches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"shipment_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"dispatch_id" uuid NOT NULL,
	CONSTRAINT "shipment_dispatches_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "shipment_dispatches_line_no_positive" CHECK ("line_no" > 0)
);
--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_pickup_company_fk" FOREIGN KEY ("tenant_id","pickup_company_id") REFERENCES "public"."companies"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_pickup_client_fk" FOREIGN KEY ("tenant_id","pickup_client_id") REFERENCES "public"."clients"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_pickup_supplier_fk" FOREIGN KEY ("tenant_id","pickup_supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_delivery_company_fk" FOREIGN KEY ("tenant_id","delivery_company_id") REFERENCES "public"."companies"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_delivery_client_fk" FOREIGN KEY ("tenant_id","delivery_client_id") REFERENCES "public"."clients"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_delivery_supplier_fk" FOREIGN KEY ("tenant_id","delivery_supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shipment_parcels" ADD CONSTRAINT "shipment_parcels_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shipment_parcels" ADD CONSTRAINT "shipment_parcels_shipment_fk" FOREIGN KEY ("tenant_id","shipment_id") REFERENCES "public"."shipments"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shipment_dispatches" ADD CONSTRAINT "shipment_dispatches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shipment_dispatches" ADD CONSTRAINT "shipment_dispatches_shipment_fk" FOREIGN KEY ("tenant_id","shipment_id") REFERENCES "public"."shipments"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "shipment_dispatches" ADD CONSTRAINT "shipment_dispatches_dispatch_fk" FOREIGN KEY ("tenant_id","dispatch_id") REFERENCES "public"."dispatches"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "shipments_company_id_fk_idx" ON "shipments" USING btree ("tenant_id","company_id");
--> statement-breakpoint
CREATE INDEX "shipments_plant_id_fk_idx" ON "shipments" USING btree ("tenant_id","plant_id");
--> statement-breakpoint
CREATE INDEX "shipments_pickup_company_id_fk_idx" ON "shipments" USING btree ("tenant_id","pickup_company_id");
--> statement-breakpoint
CREATE INDEX "shipments_pickup_client_id_fk_idx" ON "shipments" USING btree ("tenant_id","pickup_client_id");
--> statement-breakpoint
CREATE INDEX "shipments_pickup_supplier_id_fk_idx" ON "shipments" USING btree ("tenant_id","pickup_supplier_id");
--> statement-breakpoint
CREATE INDEX "shipments_delivery_company_id_fk_idx" ON "shipments" USING btree ("tenant_id","delivery_company_id");
--> statement-breakpoint
CREATE INDEX "shipments_delivery_client_id_fk_idx" ON "shipments" USING btree ("tenant_id","delivery_client_id");
--> statement-breakpoint
CREATE INDEX "shipments_delivery_supplier_id_fk_idx" ON "shipments" USING btree ("tenant_id","delivery_supplier_id");
--> statement-breakpoint
CREATE INDEX "shipment_parcels_shipment_id_fk_idx" ON "shipment_parcels" USING btree ("tenant_id","shipment_id");
--> statement-breakpoint
CREATE INDEX "shipment_dispatches_shipment_id_fk_idx" ON "shipment_dispatches" USING btree ("tenant_id","shipment_id");
--> statement-breakpoint
CREATE INDEX "shipment_dispatches_dispatch_id_fk_idx" ON "shipment_dispatches" USING btree ("tenant_id","dispatch_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "shipment_parcels_line_no" ON "shipment_parcels" USING btree ("shipment_id","line_no");
--> statement-breakpoint
CREATE UNIQUE INDEX "shipment_dispatches_line_no" ON "shipment_dispatches" USING btree ("shipment_id","line_no");
--> statement-breakpoint
CREATE UNIQUE INDEX "shipment_dispatches_once" ON "shipment_dispatches" USING btree ("shipment_id","dispatch_id");
--> statement-breakpoint
CREATE TRIGGER "shipment_parcels_line_no" BEFORE INSERT ON "shipment_parcels" FOR EACH ROW EXECUTE FUNCTION "next_line_no"('shipment_id');
--> statement-breakpoint
CREATE TRIGGER "shipment_dispatches_line_no" BEFORE INSERT ON "shipment_dispatches" FOR EACH ROW EXECUTE FUNCTION "next_line_no"('shipment_id');
--> statement-breakpoint
CREATE TRIGGER "shipments_updated_at" BEFORE UPDATE ON "shipments" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "shipments" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "shipments" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "shipments" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "shipment_parcels" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "shipment_parcels" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "shipment_parcels" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "shipment_dispatches" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "shipment_dispatches" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "shipment_dispatches" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- The Shipment's statuses (documents.status follows them: 0201)
INSERT INTO "meta"."doc_type_statuses" (doc_type, status) VALUES ('SHP', 'draft'), ('SHP', 'submitted'), ('SHP', 'cancelled')
ON CONFLICT DO NOTHING;
