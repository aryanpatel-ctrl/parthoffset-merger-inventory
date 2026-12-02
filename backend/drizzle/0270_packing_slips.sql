-- Packing Slip, as ERPNext (owner 2026-12-02: "no batch split, skip e-way bill for now, continue"; ERPNext: Packing Slip,
-- Packing Slip Item, Delivery Note Item › Packed Qty):
--   packing_slips       a dispatch's packages From Package No. to To Package No., with their Net Weight (the items' net
--                       weight × quantity) and Gross Weight in kg; a document (number PAC-YYYY-####): draft → submitted
--                       → cancelled with a reason
--   packing_slip_items  each dispatch line packed and how many (ERPNext: Delivery Note Item reference, Qty, Net Weight
--                       per piece); one line once per slip
-- A dispatch line's Packed Qty is what submitted slips packed of it (worked out, not kept)
CREATE TABLE "packing_slips" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"dispatch_id" uuid NOT NULL,
	"from_case_no" integer NOT NULL,
	"to_case_no" integer NOT NULL,
	"net_weight_pkg" numeric(14, 3) DEFAULT 0 NOT NULL,
	"gross_weight_pkg" numeric(14, 3) DEFAULT 0 NOT NULL,
	"submitted_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "packing_slips_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "packing_slips_from_case_no" CHECK ("packing_slips"."from_case_no" >= 1),
	CONSTRAINT "packing_slips_to_case_no" CHECK ("packing_slips"."to_case_no" >= "packing_slips"."from_case_no"),
	CONSTRAINT "packing_slips_weights" CHECK ("packing_slips"."net_weight_pkg" >= 0 and "packing_slips"."gross_weight_pkg" >= 0)
);
--> statement-breakpoint
CREATE TABLE "packing_slip_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"slip_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"dispatch_line_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"product_name" text NOT NULL,
	"batch_no" text,
	"description" text,
	"qty" integer NOT NULL,
	"net_weight" numeric(12, 3),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "packing_slip_items_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "packing_slip_items_line_no_positive" CHECK ("packing_slip_items"."line_no" > 0),
	CONSTRAINT "packing_slip_items_qty" CHECK ("packing_slip_items"."qty" > 0),
	CONSTRAINT "packing_slip_items_net_weight" CHECK ("packing_slip_items"."net_weight" is null or "packing_slip_items"."net_weight" >= 0),
	CONSTRAINT "packing_slip_items_description" CHECK ("packing_slip_items"."description" is null or length("packing_slip_items"."description") <= 1000)
);
--> statement-breakpoint
ALTER TABLE "packing_slips" ADD CONSTRAINT "packing_slips_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "packing_slips" ADD CONSTRAINT "packing_slips_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "packing_slips" ADD CONSTRAINT "packing_slips_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "packing_slips" ADD CONSTRAINT "packing_slips_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "packing_slips" ADD CONSTRAINT "packing_slips_dispatch_fk" FOREIGN KEY ("tenant_id","dispatch_id") REFERENCES "public"."dispatches"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "packing_slip_items" ADD CONSTRAINT "packing_slip_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "packing_slip_items" ADD CONSTRAINT "packing_slip_items_slip_fk" FOREIGN KEY ("tenant_id","slip_id") REFERENCES "public"."packing_slips"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "packing_slip_items" ADD CONSTRAINT "packing_slip_items_dispatch_line_fk" FOREIGN KEY ("tenant_id","dispatch_line_id") REFERENCES "public"."dispatch_lines"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "packing_slip_items" ADD CONSTRAINT "packing_slip_items_order_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."orders_received"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "packing_slips_company_id_fk_idx" ON "packing_slips" USING btree ("tenant_id","company_id");
--> statement-breakpoint
CREATE INDEX "packing_slips_plant_id_fk_idx" ON "packing_slips" USING btree ("tenant_id","plant_id");
--> statement-breakpoint
CREATE INDEX "packing_slips_dispatch_id_fk_idx" ON "packing_slips" USING btree ("tenant_id","dispatch_id");
--> statement-breakpoint
CREATE INDEX "packing_slip_items_slip_id_fk_idx" ON "packing_slip_items" USING btree ("tenant_id","slip_id");
--> statement-breakpoint
CREATE INDEX "packing_slip_items_dispatch_line_id_fk_idx" ON "packing_slip_items" USING btree ("tenant_id","dispatch_line_id");
--> statement-breakpoint
CREATE INDEX "packing_slip_items_order_id_fk_idx" ON "packing_slip_items" USING btree ("tenant_id","order_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "packing_slip_items_once" ON "packing_slip_items" USING btree ("slip_id","dispatch_line_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "packing_slip_items_line_no" ON "packing_slip_items" USING btree ("slip_id","line_no");
--> statement-breakpoint
CREATE TRIGGER "packing_slip_items_line_no" BEFORE INSERT ON "packing_slip_items" FOR EACH ROW EXECUTE FUNCTION "next_line_no"('slip_id');
--> statement-breakpoint
CREATE TRIGGER "packing_slips_updated_at" BEFORE UPDATE ON "packing_slips" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "packing_slips" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "packing_slips" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "packing_slips" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "packing_slip_items" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "packing_slip_items" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "packing_slip_items" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- The Packing Slip's statuses (documents.status follows them: 0201)
INSERT INTO "meta"."doc_type_statuses" (doc_type, status) VALUES ('PAC', 'draft'), ('PAC', 'submitted'), ('PAC', 'cancelled')
ON CONFLICT DO NOTHING;
