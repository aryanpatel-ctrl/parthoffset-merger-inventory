CREATE TABLE "item_uoms" (
	"tenant_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"uom" text NOT NULL,
	"factor" numeric(18, 6) NOT NULL,
	CONSTRAINT "item_uoms_item_id_uom_pk" PRIMARY KEY("item_id","uom")
);
--> statement-breakpoint
CREATE TABLE "items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"item_type" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"stock_uom" text NOT NULL,
	"hsn_code" text,
	"gst_rate" numeric(5, 2),
	"rate" numeric(18, 4),
	"rate_uom" text,
	"min_stock" numeric(18, 3),
	"reorder_qty" numeric(18, 3),
	"attributes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "items_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "master_code_counters" (
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"next_value" bigint NOT NULL,
	CONSTRAINT "master_code_counters_tenant_id_kind_pk" PRIMARY KEY("tenant_id","kind")
);
--> statement-breakpoint
CREATE TABLE "suppliers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"mailing_name" text,
	"gst_registration_type" text DEFAULT 'registered' NOT NULL,
	"gstin" text,
	"pan" text,
	"state_code" text,
	"country" text DEFAULT 'India' NOT NULL,
	"state" text,
	"city" text,
	"pincode" text,
	"address" text,
	"factory_address" text,
	"phone" text,
	"email" text,
	"website" text,
	"contact_name" text,
	"contact_phone" text,
	"contact_email" text,
	"payment_terms" text,
	"whatsapp_number" text,
	"whatsapp_consent" jsonb,
	"item_types" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "suppliers_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "item_uoms" ADD CONSTRAINT "item_uoms_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_uoms" ADD CONSTRAINT "item_uoms_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "master_code_counters" ADD CONSTRAINT "master_code_counters_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "items_tenant_code" ON "items" USING btree ("tenant_id","code");--> statement-breakpoint
CREATE INDEX "items_tenant_type_status" ON "items" USING btree ("tenant_id","item_type","status");--> statement-breakpoint
CREATE UNIQUE INDEX "suppliers_tenant_code" ON "suppliers" USING btree ("tenant_id","code");--> statement-breakpoint
CREATE INDEX "suppliers_tenant_gstin" ON "suppliers" USING btree ("tenant_id","gstin");