CREATE TABLE "batch_inspections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "batch_inspections_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"tenant_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"result" text NOT NULL,
	"inspected_on" date NOT NULL,
	"notes" text,
	"reason" text,
	"expiry_before" date,
	"expiry_after" date,
	"status_before" text NOT NULL,
	"status_after" text NOT NULL,
	"material_doc_id" uuid,
	"inspected_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "batch_inspections_kind" CHECK ("batch_inspections"."kind" in ('retest', 'extension')),
	CONSTRAINT "batch_inspections_result" CHECK ("batch_inspections"."result" in ('pass', 'fail'))
);
--> statement-breakpoint
CREATE TABLE "stock_adjustment_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"adjustment_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"item_id" uuid NOT NULL,
	"storage_location_id" uuid NOT NULL,
	"batch" text DEFAULT '' NOT NULL,
	"stock_type" text NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"entry_quantity" numeric(18, 3) NOT NULL,
	"entry_uom" text NOT NULL,
	"given_rate" numeric(18, 6),
	"remarks" text,
	"count_line_id" uuid,
	"system_qty" numeric(18, 3) NOT NULL,
	"rate" numeric(18, 6) NOT NULL,
	"value" numeric(18, 2) NOT NULL,
	"expiry_date" date,
	"posted_value" numeric(18, 4),
	"lot_before" numeric(18, 3),
	"lot_after" numeric(18, 3),
	CONSTRAINT "stock_adjustment_lines_not_zero" CHECK ("stock_adjustment_lines"."quantity" <> 0)
);
--> statement-breakpoint
CREATE TABLE "stock_adjustments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"adjustment_type" text NOT NULL,
	"reason_code" text NOT NULL,
	"reason_text" text,
	"remarks" text,
	"posting_date" date NOT NULL,
	"count_id" uuid,
	"submitted_value" numeric(18, 2),
	"posted_value" numeric(18, 2),
	"created_by" uuid,
	"submitted_by" uuid,
	"submitted_at" timestamp with time zone,
	"posted_by" uuid,
	"posted_at" timestamp with time zone,
	"posting_doc_id" uuid,
	"reversal_doc_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_adjustments_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "stock_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"batch" text NOT NULL,
	"parent_id" uuid,
	"expiry_date" date,
	"status" text DEFAULT 'usable' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_batches_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "stock_batches_status" CHECK ("stock_batches"."status" in ('usable', 'blocked')),
	CONSTRAINT "stock_batches_named" CHECK ("stock_batches"."batch" <> '')
);
--> statement-breakpoint
CREATE TABLE "stock_count_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"count_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"item_id" uuid NOT NULL,
	"storage_location_id" uuid NOT NULL,
	"batch" text DEFAULT '' NOT NULL,
	"stock_type" text NOT NULL,
	"book_at_start" numeric(18, 3) NOT NULL,
	"counted" numeric(18, 3),
	"book_at_count" numeric(18, 3),
	"counted_by" uuid,
	"counted_at" timestamp with time zone,
	"recounted" numeric(18, 3),
	"book_at_recount" numeric(18, 3),
	"recounted_by" uuid,
	"recounted_at" timestamp with time zone,
	"remarks" text,
	CONSTRAINT "stock_count_lines_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "stock_count_lines_not_negative" CHECK (coalesce("stock_count_lines"."counted", 0) >= 0 and coalesce("stock_count_lines"."recounted", 0) >= 0)
);
--> statement-breakpoint
CREATE TABLE "stock_counts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"title" text NOT NULL,
	"count_type" text NOT NULL,
	"count_date" date NOT NULL,
	"location_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"item_types" text[] DEFAULT '{}'::text[] NOT NULL,
	"remarks" text,
	"created_by" uuid,
	"started_at" timestamp with time zone,
	"started_by" uuid,
	"submitted_at" timestamp with time zone,
	"submitted_by" uuid,
	"completed_at" timestamp with time zone,
	"completed_by" uuid,
	"review_remarks" text,
	"adjustment_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_counts_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "shelf_life_days" integer;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "expiry_date" date;--> statement-breakpoint
ALTER TABLE "grn_lines" ADD COLUMN "expiry_date" date;--> statement-breakpoint
ALTER TABLE "grn_lines" ADD COLUMN "expiry_from" text;--> statement-breakpoint
ALTER TABLE "batch_inspections" ADD CONSTRAINT "batch_inspections_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "batch_inspections" ADD CONSTRAINT "batch_inspections_batch_fk" FOREIGN KEY ("tenant_id","batch_id") REFERENCES "public"."stock_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "batch_inspections" ADD CONSTRAINT "batch_inspections_doc_fk" FOREIGN KEY ("tenant_id","material_doc_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustment_lines" ADD CONSTRAINT "stock_adjustment_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustment_lines" ADD CONSTRAINT "stock_adjustment_lines_adjustment_fk" FOREIGN KEY ("tenant_id","adjustment_id") REFERENCES "public"."stock_adjustments"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustment_lines" ADD CONSTRAINT "stock_adjustment_lines_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustment_lines" ADD CONSTRAINT "stock_adjustment_lines_location_fk" FOREIGN KEY ("tenant_id","storage_location_id") REFERENCES "public"."storage_locations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustment_lines" ADD CONSTRAINT "stock_adjustment_lines_count_line_fk" FOREIGN KEY ("tenant_id","count_line_id") REFERENCES "public"."stock_count_lines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_count_fk" FOREIGN KEY ("tenant_id","count_id") REFERENCES "public"."stock_counts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_posting_doc_fk" FOREIGN KEY ("tenant_id","posting_doc_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_reversal_doc_fk" FOREIGN KEY ("tenant_id","reversal_doc_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_batches" ADD CONSTRAINT "stock_batches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_batches" ADD CONSTRAINT "stock_batches_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_batches" ADD CONSTRAINT "stock_batches_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_batches" ADD CONSTRAINT "stock_batches_parent_fk" FOREIGN KEY ("tenant_id","parent_id") REFERENCES "public"."stock_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_count_fk" FOREIGN KEY ("tenant_id","count_id") REFERENCES "public"."stock_counts"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_location_fk" FOREIGN KEY ("tenant_id","storage_location_id") REFERENCES "public"."storage_locations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_adjustment_fk" FOREIGN KEY ("tenant_id","adjustment_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "batch_inspections_batch" ON "batch_inspections" USING btree ("tenant_id","batch_id");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_adjustment_lines_no" ON "stock_adjustment_lines" USING btree ("adjustment_id","line_no");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_adjustment_lines_lot" ON "stock_adjustment_lines" USING btree ("adjustment_id","storage_location_id","item_id","batch","stock_type");--> statement-breakpoint
CREATE INDEX "stock_adjustment_lines_lot_all" ON "stock_adjustment_lines" USING btree ("tenant_id","storage_location_id","item_id","batch","stock_type");--> statement-breakpoint
CREATE INDEX "stock_adjustments_count" ON "stock_adjustments" USING btree ("tenant_id","count_id");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_batches_batch" ON "stock_batches" USING btree ("tenant_id","company_id","item_id","batch");--> statement-breakpoint
CREATE INDEX "stock_batches_parent" ON "stock_batches" USING btree ("tenant_id","parent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_count_lines_no" ON "stock_count_lines" USING btree ("count_id","line_no");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_count_lines_lot" ON "stock_count_lines" USING btree ("count_id","storage_location_id","item_id","batch","stock_type");--> statement-breakpoint
CREATE INDEX "stock_count_lines_lot_all" ON "stock_count_lines" USING btree ("tenant_id","storage_location_id","item_id","batch","stock_type");