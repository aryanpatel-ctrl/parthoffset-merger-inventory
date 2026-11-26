-- The client's artwork number on a Customer PO line (owner 2026-11-26: the SOB had to type it again): carried to its Order
ALTER TABLE "customer_po_lines" ADD COLUMN "artwork_number" text;
