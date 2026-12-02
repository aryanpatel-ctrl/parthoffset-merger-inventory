-- Stock balances follow the stock ledger by construction (ERPNext comparison 2026-12-01, item 2; ERPNext: the Bin is
-- kept from the Stock Ledger Entry). Each movement line written adds its quantity and value to its lot's balance, in the
-- same statement, by a trigger that runs as the table owner; the app's role no longer writes stock_balances at all
-- (src/db/migrate.ts revokes insert, update and delete after every migration). The ledger service locks a lot with an
-- advisory lock instead of the balance row, checks and values its legs as before, and writes only the lines.

-- 1. Any lot whose balance is not the sum of its movements is set to that sum first (the ledger is the truth; a check
--    on dev found none). The count is raised as a notice
DO $$
DECLARE
  fixed integer;
BEGIN
  WITH m AS (
    SELECT tenant_id, storage_location_id, item_id, batch, stock_type, special_stock, special_ref, sum(quantity) AS q, sum(value) AS v
    FROM "stock_movements" GROUP BY 1, 2, 3, 4, 5, 6, 7
  ), want AS (
    SELECT b.tenant_id, b.storage_location_id, b.item_id, b.batch, b.stock_type, b.special_stock, b.special_ref, coalesce(m.q, 0) AS q, coalesce(m.v, 0) AS v
    FROM "stock_balances" b LEFT JOIN m USING (tenant_id, storage_location_id, item_id, batch, stock_type, special_stock, special_ref)
    WHERE b.quantity <> coalesce(m.q, 0) OR b.value <> coalesce(m.v, 0)
  ), upd AS (
    UPDATE "stock_balances" b SET quantity = w.q, value = w.v, updated_at = now() FROM want w
    WHERE (b.tenant_id, b.storage_location_id, b.item_id, b.batch, b.stock_type, b.special_stock, b.special_ref)
        = (w.tenant_id, w.storage_location_id, w.item_id, w.batch, w.stock_type, w.special_stock, w.special_ref)
    RETURNING 1
  )
  SELECT count(*) INTO fixed FROM upd;
  IF fixed > 0 THEN RAISE NOTICE 'stock_balances: % lot(s) set to the sum of their movements', fixed; END IF;

  WITH ins AS (
    INSERT INTO "stock_balances" (tenant_id, storage_location_id, item_id, batch, stock_type, special_stock, special_ref, plant_id, company_id, quantity, value)
    SELECT m.tenant_id, m.storage_location_id, m.item_id, m.batch, m.stock_type, m.special_stock, m.special_ref, min(m.plant_id::text)::uuid, min(m.company_id::text)::uuid, sum(m.quantity), sum(m.value)
    FROM "stock_movements" m
    WHERE NOT EXISTS (SELECT 1 FROM "stock_balances" b WHERE (b.tenant_id, b.storage_location_id, b.item_id, b.batch, b.stock_type, b.special_stock, b.special_ref)
                                                          = (m.tenant_id, m.storage_location_id, m.item_id, m.batch, m.stock_type, m.special_stock, m.special_ref))
    GROUP BY m.tenant_id, m.storage_location_id, m.item_id, m.batch, m.stock_type, m.special_stock, m.special_ref
    RETURNING 1
  )
  SELECT count(*) INTO fixed FROM ins;
  IF fixed > 0 THEN RAISE NOTICE 'stock_balances: % missing lot(s) made from their movements', fixed; END IF;
END
$$;
--> statement-breakpoint

-- 2. The trigger: one movement line, one change of its lot's balance (made when the lot has none yet). Runs as the
--    owner (the app's role can't write balances), with its search path pinned
CREATE OR REPLACE FUNCTION "stock_balance_follows_movement"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  -- The lot's row changed first (an insert … on conflict would check an out line's negative quantity as a new row);
  -- made when there is none, again as a change when another transaction made it meanwhile
  LOOP
    UPDATE public.stock_balances SET quantity = quantity + NEW.quantity, value = value + NEW.value, updated_at = now()
    WHERE tenant_id = NEW.tenant_id AND storage_location_id = NEW.storage_location_id AND item_id = NEW.item_id AND batch = NEW.batch
      AND stock_type = NEW.stock_type AND special_stock = NEW.special_stock AND special_ref = NEW.special_ref;
    IF FOUND THEN RETURN NULL; END IF;
    BEGIN
      INSERT INTO public.stock_balances (tenant_id, storage_location_id, item_id, batch, stock_type, special_stock, special_ref, plant_id, company_id, quantity, value, updated_at)
      VALUES (NEW.tenant_id, NEW.storage_location_id, NEW.item_id, NEW.batch, NEW.stock_type, NEW.special_stock, NEW.special_ref, NEW.plant_id, NEW.company_id, NEW.quantity, NEW.value, now());
      RETURN NULL;
    EXCEPTION WHEN unique_violation THEN
      -- made by another transaction just now: change it
    END;
  END LOOP;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "stock_balance_follows_movement"() FROM PUBLIC;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "stock_movements_balance" ON "stock_movements";
--> statement-breakpoint
CREATE TRIGGER "stock_movements_balance" AFTER INSERT ON "stock_movements" FOR EACH ROW EXECUTE FUNCTION "stock_balance_follows_movement"();
--> statement-breakpoint
COMMENT ON TABLE "stock_balances" IS 'Each lot''s stock: the sum of its stock_movements, kept by the trigger stock_movements_balance (0199). Never written by the app';
