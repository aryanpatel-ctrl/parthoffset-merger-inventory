-- The document line on every ledger row (ERPNext comparison 2026-12-01, item 3; ERPNext: the Stock Ledger Entry's
-- voucher_detail_no; SAP: the reservation item on an issue). Every posting path names it from now on; a movement that
-- issues to or takes back from an MR line names that MR line (type MR), so the daily reconcile checks each MR line's
-- issued figure against the ledger. Rows posted before keep it empty, except the MR issues and returns, filled in
-- here from the documents that hold their material document (an issue slip's lots and returns, an Operation Card
-- entry's materials, a job work challan's store supplies and what came back of them), and the reversals of those.
ALTER TABLE "stock_movements" ADD COLUMN IF NOT EXISTS "source_doc_type" text;
--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN IF NOT EXISTS "source_line_id" uuid;
--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_source" CHECK (("source_doc_type" is null) = ("source_line_id" is null));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_movements_source_line" ON "stock_movements" USING btree ("tenant_id", "source_line_id") WHERE "source_line_id" is not null;
--> statement-breakpoint
WITH src AS (
  SELECT m.id, il.mr_line_id AS line_id FROM "stock_movements" m
    JOIN "material_issue_lots" lo ON lo.material_doc_id = m.material_doc_id JOIN "material_issue_lines" il ON il.id = lo.line_id
  UNION
  SELECT m.id, il.mr_line_id FROM "stock_movements" m
    JOIN "material_issue_returns" rt ON rt.material_doc_id = m.material_doc_id JOIN "material_issue_lines" il ON il.id = rt.line_id
  UNION
  SELECT m.id, rm.mr_line_id FROM "stock_movements" m JOIN "operation_card_row_materials" rm ON rm.material_doc_id = m.material_doc_id
  UNION
  -- A challan's store supplies and what came back of them: by item, where one store line of the challan has it
  SELECT m.id, cl.mr_line_id FROM "stock_movements" m
    JOIN "job_work_challans" c ON c.material_doc_id = m.material_doc_id
    JOIN "job_work_challan_lines" cl ON cl.challan_id = c.id AND cl.source = 'store' AND cl.mr_line_id IS NOT NULL AND cl.item_id = m.item_id
    WHERE m.movement_type = 'supply_to_job_worker'
      AND (SELECT count(*) FROM "job_work_challan_lines" x WHERE x.challan_id = c.id AND x.source = 'store' AND x.item_id = m.item_id) = 1
  UNION
  SELECT m.id, cl.mr_line_id FROM "stock_movements" m
    JOIN "job_work_inwards" w ON w.back_doc_id = m.material_doc_id JOIN "job_work_challans" c ON c.id = w.challan_id
    JOIN "job_work_challan_lines" cl ON cl.challan_id = c.id AND cl.source = 'store' AND cl.mr_line_id IS NOT NULL AND cl.item_id = m.item_id
    WHERE m.movement_type = 'supplied_back_to_store'
      AND (SELECT count(*) FROM "job_work_challan_lines" x WHERE x.challan_id = c.id AND x.source = 'store' AND x.item_id = m.item_id) = 1
), one AS (
  -- A movement traced to two lines (never expected) is left empty rather than guessed
  SELECT id, min(line_id::text)::uuid AS line_id FROM src GROUP BY id HAVING count(DISTINCT line_id) = 1
)
UPDATE "stock_movements" m SET source_doc_type = 'MR', source_line_id = one.line_id FROM one WHERE m.id = one.id AND m.source_line_id IS NULL;
--> statement-breakpoint
-- Their reversals undo the same line
UPDATE "stock_movements" r SET source_doc_type = m.source_doc_type, source_line_id = m.source_line_id
  FROM "stock_movements" m WHERE r.reversal_of = m.id AND m.source_line_id IS NOT NULL AND r.source_line_id IS NULL;
