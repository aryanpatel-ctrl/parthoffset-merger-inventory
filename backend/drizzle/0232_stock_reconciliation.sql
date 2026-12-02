-- Stock Reconciliation, as ERPNext's (ERPNext comparison 2026-12-01 items 4 and 21; package P4), made from the stock
-- adjustment rather than beside it (one document, not two):
--   1. stock_adjustments is the Stock Reconciliation (doc type ADJ keeps its numbers, rights and approval rules; the
--      screens say Stock Reconciliation): adjustment_type gives way to ERPNext's purpose, opening_stock (an Opening
--      stock adjustment) or stock_reconciliation (a stock count's, a correction)
--   2. its lines take ERPNext's qty (what the lot holds after) and valuation_rate (its rate after: the same qty with a new
--      rate changes the value only) and amount_difference. The lines there now were differences: they keep their
--      quantity (qty empty: a fixed difference) and get their amount difference (signed quantity × rate)
--   3. the manual increases and decreases (types increase, decrease, write_off) become Stock Entries (0231) of the
--      standard types Material Receipt and Material Issue, with the same ids, numbers, lines, approvals and postings:
--      their registry rows become STE (posted → submitted), their ledger rows' source type STE, their change log and
--      approval steps follow (stockAdjustment_* → stockEntry_*); then their adjustment rows go
-- Safe on any data: types a tenant has no standard Stock Entry Type for are made first; nothing assumes row counts.

-- 1. Purpose
ALTER TABLE "stock_adjustments" ADD COLUMN IF NOT EXISTS "purpose" text DEFAULT 'stock_reconciliation' NOT NULL;
--> statement-breakpoint
UPDATE "stock_adjustments" SET "purpose" = 'opening_stock' WHERE "adjustment_type" = 'opening';
--> statement-breakpoint
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_purpose" CHECK ("purpose" in ('opening_stock', 'stock_reconciliation'));
--> statement-breakpoint

-- 2. The lines' targets
ALTER TABLE "stock_adjustment_lines" ADD COLUMN IF NOT EXISTS "qty" numeric(18, 3);
--> statement-breakpoint
ALTER TABLE "stock_adjustment_lines" ADD COLUMN IF NOT EXISTS "valuation_rate" numeric(18, 6);
--> statement-breakpoint
ALTER TABLE "stock_adjustment_lines" ADD COLUMN IF NOT EXISTS "amount_difference" numeric(18, 2);
--> statement-breakpoint
UPDATE "stock_adjustment_lines" SET "amount_difference" = round("quantity" * "rate", 2) WHERE "amount_difference" IS NULL;
--> statement-breakpoint
ALTER TABLE "stock_adjustment_lines" DROP CONSTRAINT IF EXISTS "stock_adjustment_lines_not_zero";
--> statement-breakpoint
ALTER TABLE "stock_adjustment_lines" ADD CONSTRAINT "stock_adjustment_lines_not_zero" CHECK ("quantity" <> 0 or "valuation_rate" is not null or "qty" is not null);
--> statement-breakpoint
ALTER TABLE "stock_adjustment_lines" ADD CONSTRAINT "stock_adjustment_lines_targets" CHECK (coalesce("qty", 0) >= 0 and coalesce("valuation_rate", 0) >= 0);
--> statement-breakpoint

-- 3. Manual increases and decreases → Stock Entries
INSERT INTO "stock_entry_types" (tenant_id, name, purpose, is_standard)
SELECT DISTINCT a.tenant_id, CASE WHEN a.adjustment_type = 'increase' THEN 'Material Receipt' ELSE 'Material Issue' END,
       CASE WHEN a.adjustment_type = 'increase' THEN 'material_receipt' ELSE 'material_issue' END, true
FROM "stock_adjustments" a
WHERE a.adjustment_type IN ('increase', 'decrease', 'write_off')
  AND NOT EXISTS (SELECT 1 FROM "stock_entry_types" t WHERE t.tenant_id = a.tenant_id AND t.is_standard
                    AND t.purpose = CASE WHEN a.adjustment_type = 'increase' THEN 'material_receipt' ELSE 'material_issue' END)
ON CONFLICT DO NOTHING;
--> statement-breakpoint
CREATE TEMP TABLE "p4_moved_adjustments" AS
SELECT a.id, a.tenant_id, CASE WHEN a.adjustment_type = 'increase' THEN 'material_receipt' ELSE 'material_issue' END AS purpose
FROM "stock_adjustments" a WHERE a.adjustment_type IN ('increase', 'decrease', 'write_off');
--> statement-breakpoint
INSERT INTO "stock_entries" (id, tenant_id, company_id, plant_id, stock_entry_type_id, purpose, posting_date, reason_id, reason_text, remarks,
  total_outgoing_value, total_incoming_value, value_difference, submitted_value, posted_value, created_by, submitted_by, submitted_at, posted_by, posted_at,
  posting_doc_id, reversal_doc_id, created_at, updated_at)
SELECT a.id, a.tenant_id, a.company_id, a.plant_id, t.id, m.purpose, a.posting_date, a.reason_id, a.reason_text, a.remarks,
  CASE WHEN m.purpose = 'material_issue' THEN coalesce(a.posted_value, a.submitted_value) END,
  CASE WHEN m.purpose = 'material_receipt' THEN coalesce(a.posted_value, a.submitted_value) END,
  CASE WHEN m.purpose = 'material_receipt' THEN coalesce(a.posted_value, a.submitted_value) ELSE -coalesce(a.posted_value, a.submitted_value) END,
  a.submitted_value, a.posted_value, a.created_by, a.submitted_by, a.submitted_at, a.posted_by, a.posted_at, a.posting_doc_id, a.reversal_doc_id, a.created_at, a.updated_at
FROM "stock_adjustments" a JOIN "p4_moved_adjustments" m ON m.id = a.id
JOIN "stock_entry_types" t ON t.tenant_id = a.tenant_id AND t.is_standard AND t.purpose = m.purpose;
--> statement-breakpoint
-- The lines (their unit as Master › Units has it, whatever its case)
INSERT INTO "stock_entry_details" (id, tenant_id, entry_id, line_no, item_id, source_storage_location_id, target_storage_location_id, batch, stock_type,
  qty, uom, transfer_qty, basic_rate, remarks, expiry_date, amount, valuation_rate)
SELECT l.id, l.tenant_id, l.adjustment_id, l.line_no, l.item_id,
  CASE WHEN m.purpose = 'material_issue' THEN l.storage_location_id END, CASE WHEN m.purpose = 'material_receipt' THEN l.storage_location_id END,
  l.batch, l.stock_type, abs(l.entry_quantity), coalesce(u.code, l.entry_uom), abs(l.quantity),
  CASE WHEN l.given_rate IS NOT NULL AND l.entry_quantity <> 0 THEN round(l.given_rate * abs(l.quantity) / abs(l.entry_quantity), 6) END,
  l.remarks, l.expiry_date, abs(coalesce(l.posted_value, l.value)), l.rate
FROM "stock_adjustment_lines" l JOIN "p4_moved_adjustments" m ON m.id = l.adjustment_id
LEFT JOIN "units" u ON u.tenant_id = l.tenant_id AND lower(u.code) = lower(l.entry_uom);
--> statement-breakpoint
UPDATE "documents" d SET doc_type = 'STE', status = CASE d.status WHEN 'posted' THEN 'submitted' ELSE d.status END
FROM "p4_moved_adjustments" m WHERE d.id = m.id AND d.doc_type = 'ADJ';
--> statement-breakpoint
UPDATE "stock_movements" s SET source_doc_type = 'STE'
FROM "stock_adjustment_lines" l JOIN "p4_moved_adjustments" m ON m.id = l.adjustment_id
WHERE s.source_line_id = l.id AND s.source_doc_type = 'ADJ';
--> statement-breakpoint
UPDATE "change_log" c SET doc_type = 'STE' FROM "p4_moved_adjustments" m WHERE c.doc_id = m.id AND c.doc_type = 'ADJ';
--> statement-breakpoint
UPDATE "approval_requests" r SET steps = coalesce((
  SELECT jsonb_agg(CASE WHEN s->>'permission' LIKE 'stockAdjustment\_%'
                        THEN jsonb_set(s, '{permission}', to_jsonb('stockEntry_' || substr(s->>'permission', length('stockAdjustment_') + 1)))
                        ELSE s END ORDER BY o)
  FROM jsonb_array_elements(r.steps) WITH ORDINALITY AS e(s, o)), '[]'::jsonb)
FROM "p4_moved_adjustments" m WHERE r.doc_id = m.id AND jsonb_typeof(r.steps) = 'array';
--> statement-breakpoint
DELETE FROM "stock_adjustment_lines" l USING "p4_moved_adjustments" m WHERE l.adjustment_id = m.id;
--> statement-breakpoint
DELETE FROM "stock_adjustments" a USING "p4_moved_adjustments" m WHERE a.id = m.id;
--> statement-breakpoint
ALTER TABLE "stock_adjustments" DROP CONSTRAINT IF EXISTS "stock_adjustments_type";
--> statement-breakpoint
ALTER TABLE "stock_adjustments" DROP COLUMN IF EXISTS "adjustment_type";
--> statement-breakpoint
DROP TABLE IF EXISTS "p4_moved_adjustments";
