-- The new inventory (owner 2027-01-01: five pages on top of the same documents).
-- A customer's own paper is its own item, used only for that customer's jobs; its scrap is theirs or ours
ALTER TABLE "items" ADD COLUMN "owner_client_id" uuid;
--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "scrap_owner" text;
--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_owner_client_fk" FOREIGN KEY ("tenant_id","owner_client_id") REFERENCES "public"."clients"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_scrap_owner" CHECK (("items"."owner_client_id" is null and "items"."scrap_owner" is null) or ("items"."owner_client_id" is not null and "items"."scrap_owner" in ('customer', 'us')));
--> statement-breakpoint
CREATE INDEX "items_owner_client_fk_idx" ON "items" USING btree ("tenant_id","owner_client_id");
--> statement-breakpoint
-- A delivery counted pallet by pallet: several lines of one PO line on a GRN, each pallet its own batch
DROP INDEX "grn_lines_po_line";
--> statement-breakpoint
CREATE INDEX "grn_lines_grn_po_line" ON "grn_lines" USING btree ("grn_id","po_line_id");
--> statement-breakpoint
-- A transfer on its way: sent by one place, its stock moves when the other place confirms what arrived
ALTER TABLE "stock_transfers" ADD COLUMN "sent_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD COLUMN "sent_by" uuid;
--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_sent_by_fk" FOREIGN KEY ("tenant_id","sent_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "stock_transfers_sent_by_fk_idx" ON "stock_transfers" USING btree ("tenant_id","sent_by");
--> statement-breakpoint
ALTER TABLE "stock_transfer_lines" ADD COLUMN "sent_quantity" numeric(18, 3);
--> statement-breakpoint
-- Racks of a store: where a pallet stands. A label on a lot, not a stock place: putting away posts nothing
CREATE TABLE "store_racks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"storage_location_id" uuid NOT NULL,
	"name" text NOT NULL,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "store_racks_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "store_racks_status" CHECK ("store_racks"."status" in (0, 1)),
	CONSTRAINT "store_racks_name" CHECK (length(btrim("store_racks"."name")) between 1 and 40)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "store_racks_of" ON "store_racks" USING btree ("tenant_id","storage_location_id",lower("name"));
--> statement-breakpoint
ALTER TABLE "store_racks" ADD CONSTRAINT "store_racks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "store_racks" ADD CONSTRAINT "store_racks_location_fk" FOREIGN KEY ("tenant_id","storage_location_id") REFERENCES "public"."storage_locations"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE TRIGGER "store_racks_updated_at" BEFORE UPDATE ON "store_racks" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "store_racks" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "store_racks" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "store_racks" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- The rack a lot stands in; none yet (rack_id null): it waits to be put away
CREATE TABLE "lot_racks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"storage_location_id" uuid NOT NULL,
	"batch" text NOT NULL,
	"rack_id" uuid,
	"placed_by" uuid,
	"placed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lot_racks_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "lot_racks_of" UNIQUE("tenant_id","storage_location_id","item_id","batch"),
	CONSTRAINT "lot_racks_placed" CHECK (("lot_racks"."rack_id" is null) = ("lot_racks"."placed_at" is null))
);
--> statement-breakpoint
ALTER TABLE "lot_racks" ADD CONSTRAINT "lot_racks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "lot_racks" ADD CONSTRAINT "lot_racks_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "lot_racks" ADD CONSTRAINT "lot_racks_location_fk" FOREIGN KEY ("tenant_id","storage_location_id") REFERENCES "public"."storage_locations"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "lot_racks" ADD CONSTRAINT "lot_racks_rack_fk" FOREIGN KEY ("tenant_id","rack_id") REFERENCES "public"."store_racks"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "lot_racks_item_fk_idx" ON "lot_racks" USING btree ("tenant_id","item_id");
--> statement-breakpoint
CREATE INDEX "lot_racks_rack_fk_idx" ON "lot_racks" USING btree ("tenant_id","rack_id");
--> statement-breakpoint
ALTER TABLE "lot_racks" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "lot_racks" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "lot_racks" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- A customer's own paper coming in (receipt) and what is left going back (return)
CREATE TABLE "customer_papers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"client_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"storage_location_id" uuid NOT NULL,
	"doc_date" date NOT NULL,
	"challan_no" text,
	"vehicle_no" text,
	"challan_quantity" numeric(18, 3),
	"qc_by" uuid,
	"qc_at" timestamp with time zone,
	"posted_doc_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_papers_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "customer_papers_direction" CHECK ("customer_papers"."direction" in ('receipt', 'return'))
);
--> statement-breakpoint
ALTER TABLE "customer_papers" ADD CONSTRAINT "customer_papers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "customer_papers" ADD CONSTRAINT "customer_papers_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "customer_papers" ADD CONSTRAINT "customer_papers_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "customer_papers" ADD CONSTRAINT "customer_papers_client_fk" FOREIGN KEY ("tenant_id","client_id") REFERENCES "public"."clients"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "customer_papers" ADD CONSTRAINT "customer_papers_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "customer_papers" ADD CONSTRAINT "customer_papers_location_fk" FOREIGN KEY ("tenant_id","storage_location_id") REFERENCES "public"."storage_locations"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "customer_papers_plant_fk_idx" ON "customer_papers" USING btree ("tenant_id","plant_id");
--> statement-breakpoint
CREATE INDEX "customer_papers_client_fk_idx" ON "customer_papers" USING btree ("tenant_id","client_id");
--> statement-breakpoint
CREATE INDEX "customer_papers_item_fk_idx" ON "customer_papers" USING btree ("tenant_id","item_id");
--> statement-breakpoint
CREATE INDEX "customer_papers_location_fk_idx" ON "customer_papers" USING btree ("tenant_id","storage_location_id");
--> statement-breakpoint
CREATE TRIGGER "customer_papers_updated_at" BEFORE UPDATE ON "customer_papers" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "customer_papers" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "customer_papers" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "customer_papers" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- Its pallets: counted, then accepted / damaged at QC
CREATE TABLE "customer_paper_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"paper_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"batch" text NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"matches" boolean,
	"damaged" numeric(18, 3) DEFAULT '0' NOT NULL,
	"bad_returned_at" timestamp with time zone,
	CONSTRAINT "customer_paper_lines_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "customer_paper_lines_figures" CHECK ("customer_paper_lines"."quantity" > 0 and "customer_paper_lines"."damaged" >= 0 and "customer_paper_lines"."damaged" <= "customer_paper_lines"."quantity")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "customer_paper_lines_no" ON "customer_paper_lines" USING btree ("paper_id","line_no");
--> statement-breakpoint
ALTER TABLE "customer_paper_lines" ADD CONSTRAINT "customer_paper_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "customer_paper_lines" ADD CONSTRAINT "customer_paper_lines_paper_fk" FOREIGN KEY ("tenant_id","paper_id") REFERENCES "public"."customer_papers"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "customer_paper_lines_paper_fk_idx" ON "customer_paper_lines" USING btree ("tenant_id","paper_id");
--> statement-breakpoint
ALTER TABLE "customer_paper_lines" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "customer_paper_lines" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "customer_paper_lines" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
INSERT INTO "meta"."doc_type_statuses" (doc_type, status) VALUES ('CP', 'waiting_qc'), ('CP', 'done'), ('CP', 'cancelled') ON CONFLICT DO NOTHING;
