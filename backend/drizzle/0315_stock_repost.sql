-- Repost of stock values after a back-dated posting (ERP deep dive 2026-12-22 §8.10; ERPNext: Repost Item Valuation,
-- stock_ledger.update_entries_after). A posting dated before later movements of its lots changes the moving average those
-- later movements left at: the ledger now values them again, in ledger order, and the change follows the stock where
-- it went (a transfer's other lot, a reversal). Only the value of a movement changes, never its quantity, lot or moment,
-- and only through stock_repost_value (run as the owner: the app's role still may not update stock_movements), which
-- keeps every old value in stock_value_reposts.

-- 1. How each movement got its value, so it can be worked out again:
--    given     the value it brought (a receipt's rate, opening stock, a rate typed): kept
--    average   the lot's moving average then (every out movement; an in movement that took the lot's own rate)
--    pair      a transfer's in leg: what its out leg (the line before, same document) took out
--    reverses  a reversal's in leg (or value line): the opposite of the movement it reverses
--    target    a Stock Reconciliation's new valuation rate (target_rate): the lot's stock × that rate, less its value
--    repack    a Repack's finished item: its share of what the consumed rows took out, less the other made rows
--    zero      a quantity-only count at receipt: no value
ALTER TABLE "stock_movements" ADD COLUMN "value_rule" text NOT NULL DEFAULT 'given';--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "target_rate" numeric(18, 6);--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_value_rule" CHECK ("value_rule" IN ('given', 'average', 'pair', 'reverses', 'target', 'repack', 'zero'));--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_target_rate" CHECK (("value_rule" = 'target') = ("target_rate" IS NOT NULL));--> statement-breakpoint

-- The movements posted until now, by their type (a Repack's finished rows and an in movement valued at the lot's
-- rate stay 'given': which ones were rated by hand is not known)
UPDATE "stock_movements" SET "value_rule" = 'zero' WHERE "movement_type" IN ('receipt_count_more', 'receipt_count_less');--> statement-breakpoint
UPDATE "stock_movements" SET "value_rule" = 'average' WHERE "quantity" < 0 AND "value_rule" = 'given';--> statement-breakpoint
UPDATE "stock_movements" m SET "value_rule" = 'pair'
FROM "stock_movements" p
WHERE m."quantity" > 0 AND m."value_rule" = 'given'
  AND m."movement_type" IN ('transfer', 'issue_to_job', 'return_from_job', 'to_job_worker', 'back_from_job_worker', 'supply_to_job_worker',
                            'supplied_back_to_store', 'fg_qc', 'fg_to_order', 'fg_release', 'to_rework', 'from_rework')
  AND p."material_doc_id" = m."material_doc_id" AND p."line_no" = m."line_no" - 1 AND p."movement_type" = m."movement_type" AND p."quantity" = -m."quantity";--> statement-breakpoint
UPDATE "stock_movements" SET "value_rule" = 'reverses'
WHERE "reversal_of" IS NOT NULL AND "value_rule" = 'given' AND ("quantity" > 0 OR "movement_type" = 'revaluation');--> statement-breakpoint
UPDATE "stock_movements" m SET "value_rule" = 'target', "target_rate" = r."rate"
FROM (
  SELECT "id", coalesce(sum("value") OVER w / nullif(sum("quantity") OVER w, 0), 0) AS "rate"
  FROM "stock_movements"
  WINDOW w AS (PARTITION BY "tenant_id", "storage_location_id", "item_id", "batch", "stock_type", "special_stock", "special_ref"
               ORDER BY "moment", "created_at", "material_doc_id", "line_no")
) r
WHERE r."id" = m."id" AND m."movement_type" = 'revaluation' AND m."reversal_of" IS NULL;--> statement-breakpoint

-- 2. Every value a repost changed: which movement, what it was and what it became, and the back-dated posting that
--    changed it (read on the posting and in the stock ledger)
CREATE TABLE "stock_value_reposts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "movement_id" uuid NOT NULL REFERENCES "stock_movements"("id"),
  "cause_doc_id" uuid NOT NULL REFERENCES "material_documents"("id"),
  "old_value" numeric(18, 4) NOT NULL,
  "new_value" numeric(18, 4) NOT NULL,
  "at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX "stock_value_reposts_movement" ON "stock_value_reposts" ("movement_id");--> statement-breakpoint
CREATE INDEX "stock_value_reposts_cause" ON "stock_value_reposts" ("cause_doc_id");--> statement-breakpoint
CREATE INDEX "stock_value_reposts_tenant" ON "stock_value_reposts" ("tenant_id");--> statement-breakpoint
ALTER TABLE "stock_value_reposts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "stock_value_reposts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "stock_value_reposts" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint

-- 3. The one way a posted value changes: the movement's value, its lot's balance with it, and the old value kept.
--    Runs as the owner, only on the signed-in tenant's movements
CREATE OR REPLACE FUNCTION "stock_repost_value"(p_movement uuid, p_value numeric, p_cause uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  m public.stock_movements%ROWTYPE;
BEGIN
  SELECT * INTO m FROM public.stock_movements WHERE id = p_movement FOR UPDATE;
  IF NOT FOUND OR m.tenant_id IS DISTINCT FROM nullif(current_setting('app.tenant_id', true), '')::uuid THEN
    RAISE EXCEPTION 'stock movement % not found', p_movement;
  END IF;
  IF m.value = p_value THEN RETURN; END IF;
  UPDATE public.stock_movements SET value = p_value WHERE id = p_movement;
  UPDATE public.stock_balances SET value = value + (p_value - m.value), updated_at = now()
  WHERE tenant_id = m.tenant_id AND storage_location_id = m.storage_location_id AND item_id = m.item_id AND batch = m.batch
    AND stock_type = m.stock_type AND special_stock = m.special_stock AND special_ref = m.special_ref;
  INSERT INTO public.stock_value_reposts (tenant_id, movement_id, cause_doc_id, old_value, new_value)
  VALUES (m.tenant_id, p_movement, p_cause, m.value, p_value);
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION "stock_repost_value"(uuid, numeric, uuid) FROM PUBLIC;
