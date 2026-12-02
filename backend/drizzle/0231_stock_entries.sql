-- Stock Entry, as ERPNext's (ERPNext comparison 2026-12-01 items 4 and 21; package P4): stock_entries and
-- stock_entry_details for the entries made on their own (Material Receipt, Material Issue, Repack: reel to sheets, cut
-- leftovers), each of a Stock Entry Type (0230). Lifecycle (src/modules/stock/stock.module.ts, type STE): draft →
-- pending_approval → approved → submitted (posted to the ledger), rejected back to the maker, cancelled (a submitted one
-- by reversing its posting). The stock adjustments' manual increases and decreases are moved here in 0232.
-- Rights: stockEntry_read, _create, _update, _approve, _post and _approve_own to every role (and user's own rights)
-- holding the stock adjustment's same right (they made those increases and decreases); an approval rule of the stock
-- adjustment (ADJ) is copied for the Stock Entry (STE), its steps' stockAdjustment_* rights as stockEntry_*.
CREATE TABLE "stock_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"stock_entry_type_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"posting_date" date NOT NULL,
	"from_storage_location_id" uuid,
	"to_storage_location_id" uuid,
	"reason_id" uuid,
	"reason_text" text,
	"remarks" text,
	"total_outgoing_value" numeric(18, 2),
	"total_incoming_value" numeric(18, 2),
	"value_difference" numeric(18, 2),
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
	CONSTRAINT "stock_entries_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "stock_entries_purpose" CHECK ("purpose" in ('material_issue', 'material_receipt', 'repack'))
);
--> statement-breakpoint
ALTER TABLE "stock_entries" ADD CONSTRAINT "stock_entries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");
--> statement-breakpoint
ALTER TABLE "stock_entries" ADD CONSTRAINT "stock_entries_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "stock_entries" ADD CONSTRAINT "stock_entries_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "stock_entries" ADD CONSTRAINT "stock_entries_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "stock_entries" ADD CONSTRAINT "stock_entries_type_fk" FOREIGN KEY ("tenant_id","stock_entry_type_id") REFERENCES "public"."stock_entry_types"("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "stock_entries" ADD CONSTRAINT "stock_entries_from_location_fk" FOREIGN KEY ("tenant_id","from_storage_location_id") REFERENCES "public"."storage_locations"("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "stock_entries" ADD CONSTRAINT "stock_entries_to_location_fk" FOREIGN KEY ("tenant_id","to_storage_location_id") REFERENCES "public"."storage_locations"("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "stock_entries" ADD CONSTRAINT "stock_entries_reason_fk" FOREIGN KEY ("tenant_id","reason_id") REFERENCES "public"."reasons"("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "stock_entries" ADD CONSTRAINT "stock_entries_posting_doc_fk" FOREIGN KEY ("tenant_id","posting_doc_id") REFERENCES "public"."documents"("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "stock_entries" ADD CONSTRAINT "stock_entries_reversal_doc_fk" FOREIGN KEY ("tenant_id","reversal_doc_id") REFERENCES "public"."documents"("tenant_id","id");
--> statement-breakpoint
CREATE INDEX "stock_entries_list" ON "stock_entries" USING btree ("tenant_id","posting_date","created_at");
--> statement-breakpoint
CREATE INDEX "stock_entries_company_id_fk_idx" ON "stock_entries" USING btree ("tenant_id","company_id");
--> statement-breakpoint
CREATE INDEX "stock_entries_plant_id_fk_idx" ON "stock_entries" USING btree ("tenant_id","plant_id");
--> statement-breakpoint
CREATE INDEX "stock_entries_stock_entry_type_id_fk_idx" ON "stock_entries" USING btree ("tenant_id","stock_entry_type_id");
--> statement-breakpoint
CREATE INDEX "stock_entries_from_storage_location_id_fk_idx" ON "stock_entries" USING btree ("tenant_id","from_storage_location_id");
--> statement-breakpoint
CREATE INDEX "stock_entries_to_storage_location_id_fk_idx" ON "stock_entries" USING btree ("tenant_id","to_storage_location_id");
--> statement-breakpoint
CREATE INDEX "stock_entries_reason_id_fk_idx" ON "stock_entries" USING btree ("tenant_id","reason_id");
--> statement-breakpoint
CREATE INDEX "stock_entries_posting_doc_id_fk_idx" ON "stock_entries" USING btree ("tenant_id","posting_doc_id");
--> statement-breakpoint
CREATE INDEX "stock_entries_reversal_doc_id_fk_idx" ON "stock_entries" USING btree ("tenant_id","reversal_doc_id");
--> statement-breakpoint
CREATE TRIGGER "stock_entries_updated_at" BEFORE UPDATE ON "stock_entries" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "stock_entries" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "stock_entries" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "stock_entries" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE TABLE "stock_entry_details" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"entry_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"item_id" uuid NOT NULL,
	"source_storage_location_id" uuid,
	"target_storage_location_id" uuid,
	"batch" text DEFAULT '' NOT NULL,
	"stock_type" text DEFAULT 'unrestricted' NOT NULL,
	"qty" numeric(18, 3) NOT NULL,
	"uom" text NOT NULL,
	"transfer_qty" numeric(18, 3) NOT NULL,
	"basic_rate" numeric(18, 6),
	"set_basic_rate_manually" boolean DEFAULT false NOT NULL,
	"is_finished_item" boolean DEFAULT false NOT NULL,
	"expiry_date" date,
	"remarks" text,
	"amount" numeric(18, 4),
	"valuation_rate" numeric(18, 6),
	CONSTRAINT "stock_entry_details_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "stock_entry_details_line_no_positive" CHECK ("line_no" > 0),
	CONSTRAINT "stock_entry_details_place" CHECK ("source_storage_location_id" is not null or "target_storage_location_id" is not null),
	CONSTRAINT "stock_entry_details_qty" CHECK ("qty" > 0 and "transfer_qty" > 0),
	CONSTRAINT "stock_entry_details_rate" CHECK (coalesce("basic_rate", 0) >= 0),
	CONSTRAINT "stock_entry_details_stock_type" CHECK ("stock_type" in ('unrestricted', 'quality', 'blocked'))
);
--> statement-breakpoint
ALTER TABLE "stock_entry_details" ADD CONSTRAINT "stock_entry_details_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");
--> statement-breakpoint
ALTER TABLE "stock_entry_details" ADD CONSTRAINT "stock_entry_details_entry_fk" FOREIGN KEY ("tenant_id","entry_id") REFERENCES "public"."stock_entries"("tenant_id","id") ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE "stock_entry_details" ADD CONSTRAINT "stock_entry_details_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "stock_entry_details" ADD CONSTRAINT "stock_entry_details_source_fk" FOREIGN KEY ("tenant_id","source_storage_location_id") REFERENCES "public"."storage_locations"("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "stock_entry_details" ADD CONSTRAINT "stock_entry_details_target_fk" FOREIGN KEY ("tenant_id","target_storage_location_id") REFERENCES "public"."storage_locations"("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "stock_entry_details" ADD CONSTRAINT "stock_entry_details_uom_fk" FOREIGN KEY ("tenant_id","uom") REFERENCES "public"."units"("tenant_id","code");
--> statement-breakpoint
CREATE UNIQUE INDEX "stock_entry_details_line_no" ON "stock_entry_details" USING btree ("entry_id","line_no");
--> statement-breakpoint
CREATE INDEX "stock_entry_details_entry_id_fk_idx" ON "stock_entry_details" USING btree ("tenant_id","entry_id");
--> statement-breakpoint
CREATE INDEX "stock_entry_details_item_id_fk_idx" ON "stock_entry_details" USING btree ("tenant_id","item_id");
--> statement-breakpoint
CREATE INDEX "stock_entry_details_source_storage_location_id_fk_idx" ON "stock_entry_details" USING btree ("tenant_id","source_storage_location_id");
--> statement-breakpoint
CREATE INDEX "stock_entry_details_target_storage_location_id_fk_idx" ON "stock_entry_details" USING btree ("tenant_id","target_storage_location_id");
--> statement-breakpoint
CREATE INDEX "stock_entry_details_uom_fk_idx" ON "stock_entry_details" USING btree ("tenant_id","uom");
--> statement-breakpoint
CREATE TRIGGER "stock_entry_details_line_no" BEFORE INSERT ON "stock_entry_details" FOR EACH ROW EXECUTE FUNCTION "next_line_no"('entry_id');
--> statement-breakpoint
ALTER TABLE "stock_entry_details" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "stock_entry_details" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "stock_entry_details" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- The Stock Entry's statuses (documents.status follows them: 0201)
INSERT INTO "meta"."doc_type_statuses" (doc_type, status) VALUES
  ('STE', 'draft'), ('STE', 'pending_approval'), ('STE', 'approved'), ('STE', 'rejected'), ('STE', 'submitted'), ('STE', 'cancelled')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- The rights, as the stock adjustment's
UPDATE "roles" r SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest(r."permissions" || ARRAY(
    SELECT 'stockEntry_' || substr(x, length('stockAdjustment_') + 1) FROM unnest(r."permissions") AS x
    WHERE x IN ('stockAdjustment_read', 'stockAdjustment_create', 'stockAdjustment_update', 'stockAdjustment_approve', 'stockAdjustment_post', 'stockAdjustment_approve_own')
  )) AS p)
WHERE r."permissions" && ARRAY['stockAdjustment_read', 'stockAdjustment_create', 'stockAdjustment_update', 'stockAdjustment_approve', 'stockAdjustment_post', 'stockAdjustment_approve_own']::text[];
--> statement-breakpoint
UPDATE "users" u SET "extra_permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest(u."extra_permissions" || ARRAY(
    SELECT 'stockEntry_' || substr(x, length('stockAdjustment_') + 1) FROM unnest(u."extra_permissions") AS x
    WHERE x IN ('stockAdjustment_read', 'stockAdjustment_create', 'stockAdjustment_update', 'stockAdjustment_approve', 'stockAdjustment_post', 'stockAdjustment_approve_own')
  )) AS p)
WHERE u."extra_permissions" && ARRAY['stockAdjustment_read', 'stockAdjustment_create', 'stockAdjustment_update', 'stockAdjustment_approve', 'stockAdjustment_post', 'stockAdjustment_approve_own']::text[];
--> statement-breakpoint
UPDATE "users" u SET "revoked_permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest(u."revoked_permissions" || ARRAY(
    SELECT 'stockEntry_' || substr(x, length('stockAdjustment_') + 1) FROM unnest(u."revoked_permissions") AS x
    WHERE x IN ('stockAdjustment_read', 'stockAdjustment_create', 'stockAdjustment_update', 'stockAdjustment_approve', 'stockAdjustment_post', 'stockAdjustment_approve_own')
  )) AS p)
WHERE u."revoked_permissions" && ARRAY['stockAdjustment_read', 'stockAdjustment_create', 'stockAdjustment_update', 'stockAdjustment_approve', 'stockAdjustment_post', 'stockAdjustment_approve_own']::text[];
--> statement-breakpoint
-- The stock adjustment's approval rules, for the Stock Entry too (its steps' rights as the Stock Entry's)
INSERT INTO "approval_rules" (tenant_id, doc_type, name, company_id, plant_id, min_amount, max_amount, steps, status)
SELECT a.tenant_id, 'STE', a.name, a.company_id, a.plant_id, a.min_amount, a.max_amount,
       coalesce((SELECT jsonb_agg(CASE WHEN s->>'permission' LIKE 'stockAdjustment\_%'
                                       THEN jsonb_set(s, '{permission}', to_jsonb('stockEntry_' || substr(s->>'permission', length('stockAdjustment_') + 1)))
                                       ELSE s END ORDER BY o)
                 FROM jsonb_array_elements(a.steps) WITH ORDINALITY AS e(s, o)), '[]'::jsonb),
       a.status
FROM "approval_rules" a
WHERE a.doc_type = 'ADJ' AND jsonb_typeof(a.steps) = 'array';
--> statement-breakpoint
-- The ledger's new movement types (src/modules/stock/domain/movement-types.ts): a Stock Reconciliation's new valuation
-- rate (revaluation, value only), and the Stock Entry's Material Receipt, Material Issue and Repack rows
ALTER TABLE "stock_movements" DROP CONSTRAINT IF EXISTS "stock_movements_movement_type";
--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_movement_type" CHECK (movement_type in ('opening', 'receipt', 'issue', 'issue_return', 'return_supplier', 'scrap', 'adjustment_in', 'adjustment_out', 'revaluation', 'material_receipt', 'material_issue', 'repack_out', 'repack_in', 'repack_finished', 'receipt_count_more', 'receipt_count_less', 'transfer', 'issue_to_job', 'return_from_job', 'used_by_job', 'to_job_worker', 'back_from_job_worker', 'supply_to_job_worker', 'supplied_back_to_store', 'used_at_job_worker', 'production_receipt', 'fg_qc', 'delivery', 'scrap_receipt', 'scrap_sale', 'fg_write_off', 'fg_to_order', 'customer_return', 'fg_release', 'to_rework', 'from_rework'));
--> statement-breakpoint
-- A value-only row moves no quantity; every other row moves some
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_quantity_kind" CHECK ((movement_type = 'revaluation') = (quantity = 0)) NOT VALID;
