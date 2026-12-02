-- The unit an item is bought in (ERPNext: Item.purchase_uom; report 2026-12-01 item 15): Ream or Kg for a paper kept in
-- Sheets. RFQ, PO and MR buy lines start in it. It is one of the item's own units: its stock unit, one of its purchase
-- units (item_uoms), or a unit Master › Unit Conversions converts to its stock unit; checked when the transaction ends
-- (the item and its purchase units are saved one after the other).
--   Backfill: the unit an item's rate is for, when that is not its stock unit and the item has it (the PO form already
--   started a line in it); every other item none, so its lines start as today (RFQ: by the Kg when the item has a Kg
--   conversion, else in the stock unit; PO: the rate's unit, else the stock unit)
-- Also supplier_material_terms.purchase_uom becomes a link to Master › Units: a unit written in another spelling or case
-- takes the unit's code; one the company has in no spelling is taken off the term (raised as a NOTICE)

ALTER TABLE "items" ADD COLUMN "purchase_uom" text;
--> statement-breakpoint
UPDATE "items" i SET "purchase_uom" = i."rate_uom"
  WHERE i."rate_uom" IS NOT NULL AND i."rate_uom" <> i."stock_uom"
    AND EXISTS (SELECT 1 FROM "item_uoms" u WHERE u.item_id = i.id AND u."uom" = i."rate_uom");
--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_purchase_uom_fk" FOREIGN KEY ("tenant_id","purchase_uom") REFERENCES "public"."units"("tenant_id","code") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "items_purchase_uom_fk_idx" ON "items" USING btree ("tenant_id","purchase_uom");
--> statement-breakpoint
CREATE FUNCTION "item_purchase_uom_ok"(item uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT i."purchase_uom" IS NULL OR i."purchase_uom" = i."stock_uom"
    OR EXISTS (SELECT 1 FROM "public"."item_uoms" u WHERE u.item_id = i.id AND u."uom" = i."purchase_uom")
    OR EXISTS (SELECT 1 FROM "public"."unit_conversions" c WHERE c.tenant_id = i.tenant_id
      AND ((c.from_code = i."purchase_uom" AND c.to_code = i."stock_uom") OR (c.from_code = i."stock_uom" AND c.to_code = i."purchase_uom")))
  FROM "public"."items" i WHERE i.id = item
$$;
--> statement-breakpoint
CREATE FUNCTION "items_purchase_uom_check"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target uuid;
  it record;
BEGIN
  IF TG_TABLE_NAME = 'items' THEN target := NEW.id; ELSE target := OLD.item_id; END IF;
  SELECT i."name", i."purchase_uom", i."stock_uom" INTO it FROM "public"."items" i WHERE i.id = target;
  IF it."purchase_uom" IS NOT NULL AND NOT item_purchase_uom_ok(target) THEN
    RAISE EXCEPTION '% is bought in %, but % is not one of its units: give it a conversion from % to %, or choose another unit to buy it in',
      it."name", it."purchase_uom", it."purchase_uom", it."purchase_uom", it."stock_uom" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "items_purchase_uom_check" AFTER INSERT OR UPDATE OF "purchase_uom", "stock_uom" ON "items" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."purchase_uom" IS NOT NULL) EXECUTE FUNCTION "items_purchase_uom_check"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "item_uoms_purchase_uom_check" AFTER DELETE OR UPDATE ON "item_uoms" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "items_purchase_uom_check"();
--> statement-breakpoint

-- Supplier terms' unit: the unit's code
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT t.id, t."purchase_uom" FROM "supplier_material_terms" t WHERE t."purchase_uom" IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM "units" u WHERE u.tenant_id = t.tenant_id AND (lower(u.code) = lower(btrim(t."purchase_uom")) OR lower(btrim(t."purchase_uom")) = ANY(u.aliases))) LOOP
    RAISE NOTICE '0211 supplier term %: unit "%" is in no spelling a unit of the company: taken off', r.id, r.purchase_uom;
  END LOOP;
END $$;
--> statement-breakpoint
UPDATE "supplier_material_terms" t SET "purchase_uom" = r.code FROM (
  SELECT DISTINCT ON (x.id) x.id, u.code FROM "supplier_material_terms" x
    JOIN "units" u ON u.tenant_id = x.tenant_id AND (lower(u.code) = lower(btrim(x."purchase_uom")) OR lower(btrim(x."purchase_uom")) = ANY(u.aliases))
  ORDER BY x.id, u.code = btrim(x."purchase_uom") DESC, lower(u.code) = lower(btrim(x."purchase_uom")) DESC, u.code
) r WHERE r.id = t.id AND t."purchase_uom" IS DISTINCT FROM r.code;
--> statement-breakpoint
UPDATE "supplier_material_terms" t SET "purchase_uom" = NULL
  WHERE t."purchase_uom" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "units" u WHERE u.tenant_id = t.tenant_id AND u.code = t."purchase_uom");
--> statement-breakpoint
ALTER TABLE "supplier_material_terms" ADD CONSTRAINT "supplier_material_terms_purchase_uom_fk" FOREIGN KEY ("tenant_id","purchase_uom") REFERENCES "public"."units"("tenant_id","code") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "supplier_material_terms_purchase_uom_fk_idx" ON "supplier_material_terms" USING btree ("tenant_id","purchase_uom");
