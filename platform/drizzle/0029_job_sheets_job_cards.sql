CREATE TABLE "job_card_increases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"from_qty" integer NOT NULL,
	"to_qty" integer NOT NULL,
	"extra_sheets" integer NOT NULL,
	"before" jsonb NOT NULL,
	"paper_sheets_after" integer NOT NULL,
	"mr_id" uuid,
	"undone_at" timestamp with time zone,
	"undo_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_card_increases_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "job_card_increases_quantities" CHECK ("job_card_increases"."to_qty" > "job_card_increases"."from_qty" and "job_card_increases"."extra_sheets" > 0)
);
--> statement-breakpoint
CREATE TABLE "job_cards" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"sheet_id" uuid NOT NULL,
	"sheet_revision" integer NOT NULL,
	"typed_number" boolean DEFAULT false NOT NULL,
	"paper_item_id" uuid NOT NULL,
	"paper_name" text NOT NULL,
	"job_size" text,
	"machine_name" text,
	"sheet_quantity" integer NOT NULL,
	"wastage" integer NOT NULL,
	"paper_cut" integer NOT NULL,
	"paper_sheets" integer NOT NULL,
	"rows" jsonb NOT NULL,
	"process" jsonb NOT NULL,
	"notes" text,
	"completed_at" timestamp with time zone,
	"cancel_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_cards_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "job_cards_quantities" CHECK ("job_cards"."sheet_quantity" > 0 and "job_cards"."wastage" >= 0 and "job_cards"."paper_cut" > 0 and "job_cards"."paper_sheets" > 0)
);
--> statement-breakpoint
CREATE TABLE "job_sheet_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"row_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"batch_id" uuid,
	"batch_name" text NOT NULL,
	"ups" integer NOT NULL,
	"production_qty" integer NOT NULL,
	"completed_qty" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "job_sheet_batches_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "job_sheet_batches_ups" CHECK ("job_sheet_batches"."ups" > 0),
	CONSTRAINT "job_sheet_batches_production" CHECK ("job_sheet_batches"."production_qty" > 0),
	CONSTRAINT "job_sheet_batches_completed" CHECK ("job_sheet_batches"."completed_qty" >= 0)
);
--> statement-breakpoint
CREATE TABLE "job_sheet_rows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"sheet_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"artwork_id" uuid NOT NULL,
	"sob_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"ups" integer NOT NULL,
	"production_qty" integer NOT NULL,
	"completed_qty" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "job_sheet_rows_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "job_sheet_rows_ups" CHECK ("job_sheet_rows"."ups" > 0),
	CONSTRAINT "job_sheet_rows_production" CHECK ("job_sheet_rows"."production_qty" > 0),
	CONSTRAINT "job_sheet_rows_completed" CHECK ("job_sheet_rows"."completed_qty" >= 0)
);
--> statement-breakpoint
CREATE TABLE "job_sheets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"paper_item_id" uuid NOT NULL,
	"job_size" text,
	"paper_cut" integer NOT NULL,
	"wastage" integer DEFAULT 0 NOT NULL,
	"machine_name" text,
	"front_image_url" text NOT NULL,
	"back_image_url" text,
	"notes" text,
	"sheet_quantity" integer DEFAULT 0 NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"completed_at" timestamp with time zone,
	"cancel_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_sheets_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "job_sheets_paper_cut" CHECK ("job_sheets"."paper_cut" > 0),
	CONSTRAINT "job_sheets_wastage" CHECK ("job_sheets"."wastage" >= 0),
	CONSTRAINT "job_sheets_sheet_quantity" CHECK ("job_sheets"."sheet_quantity" >= 0)
);
--> statement-breakpoint
ALTER TABLE "job_card_increases" ADD CONSTRAINT "job_card_increases_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_increases" ADD CONSTRAINT "job_card_increases_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_increases" ADD CONSTRAINT "job_card_increases_order_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."orders_received"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_increases" ADD CONSTRAINT "job_card_increases_mr_fk" FOREIGN KEY ("tenant_id","mr_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_cards" ADD CONSTRAINT "job_cards_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_cards" ADD CONSTRAINT "job_cards_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_cards" ADD CONSTRAINT "job_cards_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_cards" ADD CONSTRAINT "job_cards_sheet_fk" FOREIGN KEY ("tenant_id","sheet_id") REFERENCES "public"."job_sheets"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_cards" ADD CONSTRAINT "job_cards_paper_fk" FOREIGN KEY ("tenant_id","paper_item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_sheet_batches" ADD CONSTRAINT "job_sheet_batches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_sheet_batches" ADD CONSTRAINT "job_sheet_batches_row_fk" FOREIGN KEY ("tenant_id","row_id") REFERENCES "public"."job_sheet_rows"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_sheet_batches" ADD CONSTRAINT "job_sheet_batches_batch_fk" FOREIGN KEY ("tenant_id","batch_id") REFERENCES "public"."order_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_sheet_rows" ADD CONSTRAINT "job_sheet_rows_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_sheet_rows" ADD CONSTRAINT "job_sheet_rows_sheet_fk" FOREIGN KEY ("tenant_id","sheet_id") REFERENCES "public"."job_sheets"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_sheet_rows" ADD CONSTRAINT "job_sheet_rows_artwork_fk" FOREIGN KEY ("tenant_id","artwork_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_sheet_rows" ADD CONSTRAINT "job_sheet_rows_sob_fk" FOREIGN KEY ("tenant_id","sob_id") REFERENCES "public"."sales_order_bookings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_sheet_rows" ADD CONSTRAINT "job_sheet_rows_order_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."orders_received"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_sheets" ADD CONSTRAINT "job_sheets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_sheets" ADD CONSTRAINT "job_sheets_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_sheets" ADD CONSTRAINT "job_sheets_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_sheets" ADD CONSTRAINT "job_sheets_paper_fk" FOREIGN KEY ("tenant_id","paper_item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_card_increases_card" ON "job_card_increases" USING btree ("tenant_id","card_id");--> statement-breakpoint
CREATE UNIQUE INDEX "job_card_increases_mr" ON "job_card_increases" USING btree ("tenant_id","mr_id");--> statement-breakpoint
CREATE INDEX "job_cards_sheet" ON "job_cards" USING btree ("tenant_id","sheet_id");--> statement-breakpoint
CREATE UNIQUE INDEX "job_sheet_batches_batch" ON "job_sheet_batches" USING btree ("row_id","batch_id");--> statement-breakpoint
CREATE INDEX "job_sheet_batches_batch_any" ON "job_sheet_batches" USING btree ("tenant_id","batch_id");--> statement-breakpoint
CREATE UNIQUE INDEX "job_sheet_rows_artwork" ON "job_sheet_rows" USING btree ("sheet_id","artwork_id");--> statement-breakpoint
CREATE INDEX "job_sheet_rows_order" ON "job_sheet_rows" USING btree ("tenant_id","order_id");--> statement-breakpoint
CREATE INDEX "job_sheet_rows_artwork_any" ON "job_sheet_rows" USING btree ("tenant_id","artwork_id");