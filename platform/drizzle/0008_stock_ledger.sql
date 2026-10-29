CREATE TABLE "material_documents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"posting_date" date NOT NULL,
	"moment" timestamp with time zone NOT NULL,
	"reference_doc_id" uuid,
	"idempotency_key" text,
	"reversal_of" uuid,
	"reason" text,
	"user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stock_balances" (
	"tenant_id" uuid NOT NULL,
	"storage_location_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"batch" text DEFAULT '' NOT NULL,
	"stock_type" text NOT NULL,
	"plant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"quantity" numeric(18, 3) DEFAULT '0' NOT NULL,
	"value" numeric(18, 4) DEFAULT '0' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_balances_tenant_id_storage_location_id_item_id_batch_stock_type_pk" PRIMARY KEY("tenant_id","storage_location_id","item_id","batch","stock_type"),
	CONSTRAINT "stock_balances_not_negative" CHECK ("stock_balances"."quantity" >= 0)
);
--> statement-breakpoint
CREATE TABLE "stock_movements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"material_doc_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"movement_type" text NOT NULL,
	"item_id" uuid NOT NULL,
	"storage_location_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"batch" text DEFAULT '' NOT NULL,
	"stock_type" text NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"value" numeric(18, 4) NOT NULL,
	"entry_quantity" numeric(18, 3) NOT NULL,
	"entry_uom" text NOT NULL,
	"moment" timestamp with time zone NOT NULL,
	"reversal_of" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "material_documents" ADD CONSTRAINT "material_documents_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_documents" ADD CONSTRAINT "material_documents_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_documents" ADD CONSTRAINT "material_documents_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_location_fk" FOREIGN KEY ("tenant_id","storage_location_id") REFERENCES "public"."storage_locations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_doc_fk" FOREIGN KEY ("tenant_id","material_doc_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_location_fk" FOREIGN KEY ("tenant_id","storage_location_id") REFERENCES "public"."storage_locations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "material_documents_idempotency" ON "material_documents" USING btree ("tenant_id","idempotency_key") WHERE "material_documents"."idempotency_key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "material_documents_one_reversal" ON "material_documents" USING btree ("reversal_of") WHERE "material_documents"."reversal_of" is not null;--> statement-breakpoint
CREATE INDEX "stock_balances_item" ON "stock_balances" USING btree ("tenant_id","item_id");--> statement-breakpoint
CREATE INDEX "stock_balances_plant" ON "stock_balances" USING btree ("tenant_id","plant_id");--> statement-breakpoint
CREATE INDEX "stock_movements_lot" ON "stock_movements" USING btree ("tenant_id","storage_location_id","item_id","batch","stock_type","moment");--> statement-breakpoint
CREATE INDEX "stock_movements_item" ON "stock_movements" USING btree ("tenant_id","item_id","moment");--> statement-breakpoint
CREATE INDEX "stock_movements_doc" ON "stock_movements" USING btree ("tenant_id","material_doc_id");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_movements_one_reversal" ON "stock_movements" USING btree ("reversal_of") WHERE "stock_movements"."reversal_of" is not null;