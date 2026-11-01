-- The unit each RFQ line asks in; lines made before it asked in the item's stock unit
ALTER TABLE "rfq_lines" ADD COLUMN "asked_uom" text;--> statement-breakpoint
UPDATE "rfq_lines" l SET "asked_uom" = i."stock_uom" FROM "items" i WHERE i."id" = l."item_id";--> statement-breakpoint
ALTER TABLE "rfq_lines" ALTER COLUMN "asked_uom" SET NOT NULL;
