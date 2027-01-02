-- The inventory gaps of the V6 PDF (owner 2027-01-01: "solve that 8 gaps, skip only the second").
-- A transfer sent is posted into an "In transit" place and stays there until the other place has it or what is missing
-- is settled (found at the sender, or lost); a part of a pallet moved has its own number
ALTER TABLE "stock_transfer_lines" ADD COLUMN "to_batch" text;
--> statement-breakpoint
ALTER TABLE "stock_transfer_lines" ADD COLUMN "received_quantity" numeric(18, 3) DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "stock_transfer_lines" ADD COLUMN "returned_quantity" numeric(18, 3) DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "stock_transfer_lines" ADD COLUMN "lost_quantity" numeric(18, 3) DEFAULT 0 NOT NULL;
--> statement-breakpoint
-- A transfer received before: all of what moved arrived (what was short never left its place)
UPDATE "stock_transfer_lines" l SET "received_quantity" = l."quantity" FROM "stock_transfers" t, "documents" d WHERE t."id" = l."transfer_id" AND d."id" = t."id" AND t."sent_at" IS NOT NULL AND d."status" = 'submitted';
--> statement-breakpoint
ALTER TABLE "stock_transfer_lines" DROP COLUMN "sent_quantity";
--> statement-breakpoint
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_settled" CHECK ("received_quantity" >= 0 and "returned_quantity" >= 0 and "lost_quantity" >= 0 and "received_quantity" + "returned_quantity" + "lost_quantity" <= "quantity");
--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_movement_type";
--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_movement_type" CHECK ("movement_type" in ('opening', 'receipt', 'issue', 'issue_return', 'return_supplier', 'scrap', 'adjustment_in', 'adjustment_out', 'revaluation', 'material_receipt', 'material_issue', 'repack_out', 'repack_in', 'repack_finished', 'receipt_count_more', 'receipt_count_less', 'transfer', 'to_transit', 'from_transit', 'transit_lost', 'to_tool_vendor', 'issue_to_job', 'return_from_job', 'used_by_job', 'to_job_worker', 'back_from_job_worker', 'supply_to_job_worker', 'supplied_back_to_store', 'used_at_job_worker', 'production_receipt', 'fg_qc', 'delivery', 'scrap_receipt', 'scrap_sale', 'fg_write_off', 'fg_to_order', 'customer_return', 'fg_release', 'to_rework', 'from_rework', 'blank_in', 'blank_out', 'reuse_in', 'reuse_out', 'reuse_move'));

--> statement-breakpoint
-- Damaged goods kept at a discount: the supplier's discount is a debit note of its own, beside the one its return may end with
ALTER TABLE "debit_notes" ADD COLUMN "is_discount" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
DROP INDEX "debit_notes_one_per_return";
--> statement-breakpoint
CREATE UNIQUE INDEX "debit_notes_one_per_return" ON "debit_notes" USING btree ("return_id") WHERE "debit_notes"."cancelled_at" is null and not "debit_notes"."is_discount";
--> statement-breakpoint
ALTER TABLE "debit_note_lines" DROP CONSTRAINT "debit_note_lines_kind";
--> statement-breakpoint
ALTER TABLE "debit_note_lines" ADD CONSTRAINT "debit_note_lines_kind" CHECK (("kind" in ('goods', 'discount') and "return_line_id" is not null and "po_line_id" is not null and "item_id" is not null and "uom" is not null)
    or ("kind" = 'charges' and "return_line_id" is null and "po_line_id" is null and "item_id" is null and "description" is not null));

--> statement-breakpoint
-- A second person approves the floor map: saved, it waits, and the last approved one stays shown. The ones drawn before count as approved
ALTER TABLE "floor_maps" ADD COLUMN "status" text DEFAULT 'waiting' NOT NULL;
--> statement-breakpoint
ALTER TABLE "floor_maps" ADD COLUMN "decided_by" uuid;
--> statement-breakpoint
ALTER TABLE "floor_maps" ADD COLUMN "decided_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "floor_maps" ADD COLUMN "decided_note" text;
--> statement-breakpoint
UPDATE "floor_maps" SET "status" = 'approved';
--> statement-breakpoint
ALTER TABLE "floor_maps" ADD CONSTRAINT "floor_maps_status" CHECK ("status" in ('waiting', 'approved', 'refused'));
--> statement-breakpoint
ALTER TABLE "floor_maps" ADD CONSTRAINT "floor_maps_decided_by_fk" FOREIGN KEY ("tenant_id", "decided_by") REFERENCES "users"("tenant_id", "id");
--> statement-breakpoint
CREATE INDEX "floor_maps_decided_by_fk_idx" ON "floor_maps" ("tenant_id", "decided_by");
--> statement-breakpoint
-- The scanners the factory scans with: each has a key of its own, only its hash is kept
CREATE TABLE "scanners" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "name" text NOT NULL,
  "key_hash" text NOT NULL,
  "status" integer DEFAULT 1 NOT NULL,
  "last_used_at" timestamp with time zone,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "scanners_tenant_id" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "scanners_key" UNIQUE ("tenant_id", "key_hash"),
  CONSTRAINT "scanners_created_by_fk" FOREIGN KEY ("tenant_id", "created_by") REFERENCES "users"("tenant_id", "id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX "scanners_name" ON "scanners" ("tenant_id", lower("name"));
--> statement-breakpoint
CREATE INDEX "scanners_created_by_fk_idx" ON "scanners" ("tenant_id", "created_by");
--> statement-breakpoint
ALTER TABLE "scanners" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "scanners" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "scanners" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "scan_records" ADD COLUMN "scanner_id" uuid;
--> statement-breakpoint
ALTER TABLE "scan_records" ADD CONSTRAINT "scan_records_scanner_fk" FOREIGN KEY ("tenant_id", "scanner_id") REFERENCES "scanners"("tenant_id", "id");
--> statement-breakpoint
CREATE INDEX "scan_records_scanner_fk_idx" ON "scan_records" ("tenant_id", "scanner_id");
--> statement-breakpoint
-- The debit note's type: a discount beside rejected goods (the words the screens show)
INSERT INTO "reasons" ("tenant_id", "kind", "code", "label", "needs_note", "applies_to")
  SELECT t.id, 'debit_note_type', 'DISCOUNT', 'Discount on goods kept', false, '{}'::text[] FROM "tenants" t
  WHERE EXISTS (SELECT 1 FROM "reasons" r WHERE r.tenant_id = t.id AND r.kind = 'debit_note_type') ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Reusable waste and our blanks at tooling vendors in the stock ledger: kept under the platform's own items (one each,
-- inactive: never picked on a document), posted at the end of the transaction that changes them (progress_queue)
ALTER TABLE "items" ADD COLUMN "system_key" text;
--> statement-breakpoint
CREATE UNIQUE INDEX "items_system_key" ON "items" USING btree ("tenant_id", "system_key") WHERE "system_key" is not null;
--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_system_inactive" CHECK ("system_key" is null or "status" = 0);
--> statement-breakpoint
ALTER TABLE "vendor_tool_stock_moves" ADD COLUMN "value" numeric(18, 4);
--> statement-breakpoint
ALTER TABLE "vendor_tool_stock_moves" ADD COLUMN "posted_doc_id" uuid;
--> statement-breakpoint
ALTER TABLE "vendor_tool_stock_moves" ADD CONSTRAINT "vendor_tool_stock_moves_posted_fk" FOREIGN KEY ("tenant_id", "posted_doc_id") REFERENCES "public"."documents"("tenant_id", "id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "vendor_tool_stock_moves_posted_fk_idx" ON "vendor_tool_stock_moves" USING btree ("tenant_id", "posted_doc_id");
--> statement-breakpoint
-- What a document put there before: its share of what left our stock with that document
UPDATE "vendor_tool_stock_moves" v SET "value" = round(s.value * v.quantity / a.pieces, 4)
FROM (SELECT m.reference_doc_id AS doc_id, -sum(x.value) AS value FROM "stock_movements" x JOIN "material_documents" m ON m.id = x.material_doc_id
    WHERE x.movement_type = 'to_tool_vendor' AND x.quantity < 0 AND x.reversal_of IS NULL GROUP BY m.reference_doc_id) s,
  (SELECT doc_id, sum(quantity) AS pieces FROM "vendor_tool_stock_moves" WHERE what = 'added' AND doc_id IS NOT NULL GROUP BY doc_id) a
WHERE v.what = 'added' AND v.doc_id = s.doc_id AND a.doc_id = v.doc_id;
--> statement-breakpoint
ALTER TABLE "progress_queue" DROP CONSTRAINT "progress_queue_kind";
--> statement-breakpoint
ALTER TABLE "progress_queue" ADD CONSTRAINT "progress_queue_kind" CHECK ("kind" in ('mr', 'order', 'cpo', 'vendor_stock', 'reusable_waste'));
--> statement-breakpoint
CREATE FUNCTION "progress_vendor_stock_queue"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM progress_enqueue(NEW.tenant_id, 'vendor_stock', ARRAY[NEW.supplier_id]);
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "progress_vendor_stock_queue" AFTER INSERT ON "vendor_tool_stock_moves" FOR EACH ROW EXECUTE FUNCTION "progress_vendor_stock_queue"();
--> statement-breakpoint
-- The work orders whose reusable waste a changed row counts in (its own, the one it took from, its run's)
CREATE FUNCTION "progress_reusable_waste_queue"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r jsonb;
  ids uuid[] := '{}';
  tenant uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN r := to_jsonb(OLD); ELSE r := to_jsonb(NEW); END IF;
  tenant := (r->>'tenant_id')::uuid;
  ids := ids || (r->>'wo_id')::uuid || (r->>'from_wo_id')::uuid;
  IF r->>'run_id' IS NOT NULL THEN ids := ids || (SELECT w.wo_id FROM "public"."work_order_runs" w WHERE w.id = (r->>'run_id')::uuid); END IF;
  PERFORM progress_enqueue(tenant, 'reusable_waste', (SELECT array_agg(DISTINCT w.wo_id) FROM "public"."work_order_runs" w WHERE w.wo_id = ANY(ids) AND w.scrap_apart));
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "progress_reusable_waste_queue" AFTER INSERT OR UPDATE OR DELETE ON "work_order_outputs" FOR EACH ROW EXECUTE FUNCTION "progress_reusable_waste_queue"();
--> statement-breakpoint
CREATE TRIGGER "progress_reusable_waste_queue" AFTER INSERT OR UPDATE OR DELETE ON "work_order_qc_decisions" FOR EACH ROW EXECUTE FUNCTION "progress_reusable_waste_queue"();
--> statement-breakpoint
CREATE TRIGGER "progress_reusable_waste_queue" AFTER INSERT OR UPDATE OR DELETE ON "work_order_inspections" FOR EACH ROW EXECUTE FUNCTION "progress_reusable_waste_queue"();
--> statement-breakpoint
CREATE TRIGGER "progress_reusable_waste_queue" AFTER INSERT OR UPDATE OR DELETE ON "work_order_make_ready_uses" FOR EACH ROW EXECUTE FUNCTION "progress_reusable_waste_queue"();
--> statement-breakpoint
CREATE TRIGGER "progress_reusable_waste_queue" AFTER INSERT OR UPDATE OR DELETE ON "reusable_waste_moves" FOR EACH ROW EXECUTE FUNCTION "progress_reusable_waste_queue"();
--> statement-breakpoint
-- A job work order closed: what went with it and did not come back is used there
CREATE FUNCTION "progress_reusable_waste_closed"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM progress_enqueue(NEW.tenant_id, 'reusable_waste', (SELECT array_agg(DISTINCT m.wo_id) FROM "public"."reusable_waste_moves" m WHERE m.job_work_id = NEW.id));
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "progress_reusable_waste_closed" AFTER UPDATE OF "status" ON "documents" FOR EACH ROW WHEN (NEW.doc_type = 'JWO' AND OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION "progress_reusable_waste_closed"();
