-- A delivery date per PO line (report 2026-12-01 item 18; ERPNext: Purchase Order Item schedule_date). A line is due on
-- its own date, else the PO's; the PO's own delivery date is the earliest of its lines' (kept by the PO service, as
-- ERPNext sets the header's schedule_date). Overdue and expected receipts (projected stock, planning) read the line's.
--   Backfill: every line takes its PO's delivery date.
ALTER TABLE "po_lines" ADD COLUMN "delivery_date" date;
--> statement-breakpoint
UPDATE "po_lines" l SET "delivery_date" = p."delivery_date" FROM "purchase_orders" p WHERE p.id = l.po_id AND p."delivery_date" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "po_lines_delivery_date" ON "po_lines" USING btree ("tenant_id", "delivery_date");
