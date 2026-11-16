-- Buying, from the ten-order scenario (backend/docs/scenario-10-orders-findings.md): the HSN code on every buying
-- document's line, frozen when the line is made (the item's HSN may change later; GST returns need what was bought)
ALTER TABLE "po_lines" ADD COLUMN "hsn_code" text;--> statement-breakpoint
ALTER TABLE "purchase_return_lines" ADD COLUMN "hsn_code" text;--> statement-breakpoint
ALTER TABLE "debit_note_lines" ADD COLUMN "hsn_code" text;--> statement-breakpoint
UPDATE "po_lines" l SET "hsn_code" = i."hsn_code" FROM "items" i WHERE i."id" = l."item_id";--> statement-breakpoint
UPDATE "purchase_return_lines" r SET "hsn_code" = coalesce(p."hsn_code", i."hsn_code") FROM "po_lines" p, "items" i WHERE p."id" = r."po_line_id" AND i."id" = r."item_id";--> statement-breakpoint
UPDATE "debit_note_lines" d SET "hsn_code" = i."hsn_code" FROM "items" i WHERE i."id" = d."item_id";
--> statement-breakpoint
-- The GRN QC's reject reasons in the Reasons master (kind grn_reject), seeded with the ten the code had; a GRN line
-- keeps the code in lower case (moisture_high), as before
ALTER TABLE "reasons" DROP CONSTRAINT "reasons_kind";--> statement-breakpoint
ALTER TABLE "reasons" ADD CONSTRAINT "reasons_kind" CHECK ("reasons"."kind" = any(array['waste', 'downtime', 'qc_reject', 'close_short', 'reprint', 'grn_reject']::text[]));--> statement-breakpoint
INSERT INTO "reasons" ("tenant_id", "kind", "code", "label", "needs_note")
SELECT t."id", 'grn_reject', v.code, v.label, v.needs_note FROM "tenants" t CROSS JOIN (VALUES
  ('GSM_NOT_MATCHING', 'GSM not matching', false), ('SIZE_INCORRECT', 'Size incorrect', false), ('PHYSICAL_DAMAGE', 'Physical damage', false),
  ('WRONG_SHADE', 'Wrong shade / colour', false), ('MOISTURE_HIGH', 'Moisture content high', false), ('POOR_SURFACE', 'Poor surface quality', false),
  ('WRONG_BRAND', 'Wrong brand', false), ('EXPIRED', 'Expired', false), ('QUANTITY_MISMATCH', 'Quantity mismatch', false), ('OTHER', 'Other', true)
) AS v(code, label, needs_note)
ON CONFLICT DO NOTHING;
