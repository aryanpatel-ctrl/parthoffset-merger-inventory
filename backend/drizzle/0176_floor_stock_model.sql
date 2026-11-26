-- Owner 2026-11-23: the Production Floor is the production house. Store items reach it for a job by a Material Issue
-- (the job's own stock there); floor items (CMYK, varnish, glue, chemicals) live on it, shared, used at the steps and
-- topped up from the store.
--
-- 1. One place in words, two parts: the work in process is the floor's job stock, the production place its floor stock
--    (only where they still carry the names they were made with; a place named by the owner keeps its name).
UPDATE "storage_locations" SET "name" = 'Production Floor (job stock)' WHERE "kind" = 'wip' AND "name" = 'Work in process';--> statement-breakpoint
UPDATE "storage_locations" SET "name" = 'Production Floor (floor stock)' WHERE "kind" = 'production' AND "name" = 'Production Floor';--> statement-breakpoint
-- 2. A Pantone is mixed and bought for its job: a Store item, issued to the job like paper, no longer kept on the floor.
--    Only one with no stock on a production place and no open MR line (nothing in use changes its way).
UPDATE "items" i SET "stock_section" = 'store', "updated_at" = now()
  WHERE i."item_type" = 'ink' AND i."stock_section" = 'floor' AND i."name" ~* '^(P|PMS|PANTONE)[ .-]+\S+'
    AND NOT EXISTS (SELECT 1 FROM "stock_balances" b JOIN "storage_locations" l ON l.id = b.storage_location_id WHERE b.item_id = i.id AND l.kind = 'production' AND b.quantity <> 0)
    AND NOT EXISTS (SELECT 1 FROM "mr_lines" ml JOIN "documents" d ON d.id = ml.mr_id WHERE ml.item_id = i.id AND d.status IN ('draft', 'pending_approval', 'approved'));
