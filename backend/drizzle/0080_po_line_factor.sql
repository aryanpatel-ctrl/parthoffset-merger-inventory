ALTER TABLE "po_lines" ADD COLUMN "factor" numeric(18, 6);--> statement-breakpoint
-- The lines made before keep converting as they do today: the item's unit as it has it now (the stock unit: 1); a unit
-- the item no longer has, the line's own quantities. Row-level security set aside for the copy (the owner role)
ALTER TABLE "po_lines" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "items" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "item_uoms" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "po_lines" pl SET "factor" = CASE
  WHEN pl."uom" = i."stock_uom" THEN 1
  ELSE coalesce(
    (SELECT u."factor" FROM "item_uoms" u WHERE u."item_id" = pl."item_id" AND u."uom" = pl."uom"),
    CASE WHEN pl."quantity" > 0 AND pl."quantity_stock" > 0 THEN round(pl."quantity_stock" / pl."quantity", 6) ELSE 1 END
  )
END
FROM "items" i WHERE i."id" = pl."item_id";--> statement-breakpoint
ALTER TABLE "item_uoms" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "items" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "po_lines" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "po_lines" ALTER COLUMN "factor" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "po_lines" ADD CONSTRAINT "po_lines_factor" CHECK ("po_lines"."factor" > 0);
