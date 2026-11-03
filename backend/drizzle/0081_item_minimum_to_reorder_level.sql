-- An item's minimum stock becomes its reorder level, the one place (owner 2026-11-02: the Reorder Levels page is what
-- the store watches): where the item has a minimum and no reorder level yet, in a tenant of one company (a level is a
-- company's), for an active bought item; the reorder quantity the item's, else its minimum; 7 lead days (the default).
-- Each level made gets its change document. Row-level security set aside for the copy (the owner role)
ALTER TABLE "items" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "companies" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "item_reorder_rules" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "change_log" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
WITH made AS (
  INSERT INTO "item_reorder_rules" ("tenant_id", "company_id", "item_id", "reorder_level", "reorder_qty", "lead_time_days")
  SELECT i."tenant_id", c."id", i."id", i."min_stock", CASE WHEN i."reorder_qty" > 0 THEN i."reorder_qty" ELSE i."min_stock" END, 7
  FROM "items" i
  JOIN "companies" c ON c."tenant_id" = i."tenant_id" AND c."status" = 1
  WHERE i."min_stock" > 0 AND i."status" = 1 AND i."item_type" <> 'finished'
    AND (SELECT count(*) FROM "companies" c2 WHERE c2."tenant_id" = i."tenant_id" AND c2."status" = 1) = 1
    AND NOT EXISTS (SELECT 1 FROM "item_reorder_rules" r WHERE r."tenant_id" = i."tenant_id" AND r."company_id" = c."id" AND r."item_id" = i."id" AND r."status" = 'active')
  RETURNING "id", "tenant_id", "reorder_level", "reorder_qty"
)
INSERT INTO "change_log" ("tenant_id", "doc_type", "doc_id", "action", "changes", "reason")
SELECT "tenant_id", 'ITEM_REORDER', "id", 'create',
  jsonb_build_array(jsonb_build_object('field', 'reorderLevel', 'from', null, 'to', "reorder_level"::float8), jsonb_build_object('field', 'reorderQty', 'from', null, 'to', "reorder_qty"::float8)),
  'The item''s minimum stock became its reorder level (one place for it)'
FROM made;--> statement-breakpoint
ALTER TABLE "change_log" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "item_reorder_rules" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "companies" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "items" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "items" DROP COLUMN "min_stock";--> statement-breakpoint
ALTER TABLE "items" DROP COLUMN "reorder_qty";
