ALTER TABLE "po_lines" ADD COLUMN "received_qty" numeric(18, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "po_lines" ADD COLUMN "closed_short_qty" numeric(18, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "debit_note_lines" ADD COLUMN "quantity_stock" numeric(18, 3);--> statement-breakpoint
ALTER TABLE "grn_inspection_lines" ADD COLUMN "accepted_qty" numeric(18, 3);--> statement-breakpoint
ALTER TABLE "grn_inspection_lines" ADD COLUMN "rejected_qty" numeric(18, 3);--> statement-breakpoint
ALTER TABLE "purchase_return_lines" ADD COLUMN "rejected_qty" numeric(18, 3);--> statement-breakpoint
ALTER TABLE "purchase_return_lines" ADD COLUMN "settled_qty" numeric(18, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
-- Rows made before: their order-unit figures from the stock ones (the line's own factor); debit note goods lines kept
-- in the stock unit say so in their uom, their stock quantity is their quantity
UPDATE "po_lines" SET "received_qty" = round("received_stock" / "factor", 3), "closed_short_qty" = round("closed_short_stock" / "factor", 3) WHERE "factor" > 0;--> statement-breakpoint
UPDATE "grn_inspection_lines" i SET "rejected_qty" = round(g."quantity" * i."rejected_stock" / g."received_stock", 3), "accepted_qty" = g."quantity" - round(g."quantity" * i."rejected_stock" / g."received_stock", 3) FROM "grn_lines" g WHERE g."id" = i."grn_line_id" AND g."received_stock" > 0;--> statement-breakpoint
UPDATE "purchase_return_lines" r SET "rejected_qty" = round(r."rejected_stock" / p."factor", 3), "settled_qty" = round((r."kept_stock" + r."retest_passed_stock" + r."scrap_closed_stock" + r."debited_stock") / p."factor", 3) FROM "po_lines" p WHERE p."id" = r."po_line_id" AND p."factor" > 0;--> statement-breakpoint
UPDATE "debit_note_lines" SET "quantity_stock" = "quantity" WHERE "kind" = 'goods';
