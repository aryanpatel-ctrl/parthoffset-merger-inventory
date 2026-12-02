-- One GRN or Gate Entry for goods of several POs (report 2026-12-01 item 18; ERPNext: a Purchase Receipt made from
-- several Purchase Orders): each line names its PO line, as before; grns.po_id and gate_entries.po_id stay as the
-- first PO of the delivery (the one it was started from). Every PO on it is the GRN's supplier's and plant's: the
-- database refuses a line of another supplier's or plant's PO, however it is written. Each PO links to the GRN in the
-- document flow.
--   Backfill: none (every receipt so far has one PO).
CREATE FUNCTION "receipt_line_po_check"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  head record;
  po record;
BEGIN
  IF NEW.po_line_id IS NULL THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME = 'grn_lines' THEN
    SELECT g.supplier_id, g.plant_id, g.company_id INTO head FROM "public"."grns" g WHERE g.id = NEW.grn_id;
  ELSE
    SELECT g.supplier_id, g.plant_id, g.company_id INTO head FROM "public"."gate_entries" g WHERE g.id = NEW.gate_entry_id;
  END IF;
  SELECT p.supplier_id, p.plant_id, p.company_id, d.number INTO po FROM "public"."po_lines" l JOIN "public"."purchase_orders" p ON p.id = l.po_id
    JOIN "public"."documents" d ON d.id = p.id WHERE l.id = NEW.po_line_id;
  IF head.plant_id IS DISTINCT FROM po.plant_id OR head.company_id IS DISTINCT FROM po.company_id OR (head.supplier_id IS NOT NULL AND head.supplier_id IS DISTINCT FROM po.supplier_id) THEN
    RAISE EXCEPTION 'A receipt takes the POs of one supplier and plant: % is another supplier''s or plant''s', coalesce(po.number, 'that PO') USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "grn_lines_po_check" AFTER INSERT OR UPDATE OF "po_line_id" ON "grn_lines" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "receipt_line_po_check"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "gate_entry_lines_po_check" AFTER INSERT OR UPDATE OF "po_line_id" ON "gate_entry_lines" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "receipt_line_po_check"();
--> statement-breakpoint
-- A GRN of several POs rejecting goods of each makes one purchase return per PO (its debit note bills that PO)
DROP INDEX IF EXISTS "purchase_returns_one_per_grn";
--> statement-breakpoint
CREATE UNIQUE INDEX "purchase_returns_one_per_grn" ON "purchase_returns" USING btree ("grn_id", "po_id");
