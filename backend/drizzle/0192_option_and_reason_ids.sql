-- Masters are kept by id, as an ERP keeps a link (audit 2026-11-23, SCHEMA-05 and SCHEMA-08): a rename on the master shows
-- on every document, and the foreign key guards it.
--   Process Options: an SOB's box style and label type, a product's box style (were the option's name), an ArtWork's NVZ
--     areas (were names in a text list; "No" is now nvz_none, "Other" stays as other_nvz with its words)
--   Reasons: a finished goods write-off's, a stock adjustment's, a customer return's, an MR's purpose, a GRN QC line's
--     and a purchase return line's reject reason (were the code as text), incoming material taken for another job (was
--     the label and note run together: now the reason and the note apart)
-- Each company with none of a kind yet is given the starting list the code had (used while it had none, so nothing
-- changes on the day). A name or code a document kept that its master no longer has (renamed since) is added to the
-- master inactive, so the document keeps it and new documents are not offered it. Then the old text columns go.

-- 1. The starting lists, for a company with none of the kind yet
INSERT INTO "process_options" ("tenant_id", "kind", "name")
  SELECT t.id, s.kind, s.name FROM "tenants" t
  CROSS JOIN (VALUES
    ('box_style', 'RTI'), ('box_style', 'Auto Lock Bottom'), ('box_style', 'Crash Lock Bottom'), ('box_style', 'Universal'), ('box_style', 'Mailer Box'), ('box_style', 'Other'),
    ('nvz', 'Batch No'), ('nvz', 'Side Pesting'), ('nvz', 'Bottom Pesting'), ('nvz', 'Flap Overseal'),
    ('label_type', 'Normal'), ('label_type', 'Sticker')
  ) AS s(kind, name)
  WHERE NOT EXISTS (SELECT 1 FROM "process_options" o WHERE o.tenant_id = t.id AND o.kind = s.kind)
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "reasons" ("tenant_id", "kind", "code", "label", "needs_note")
  SELECT t.id, s.kind, s.code, s.label, s.needs_note FROM "tenants" t
  CROSS JOIN (VALUES
    ('stock_adjustment', 'DAMAGED', 'Damaged', false), ('stock_adjustment', 'LOST', 'Lost', false), ('stock_adjustment', 'FOUND', 'Found', false),
    ('stock_adjustment', 'EXPIRED', 'Expired', false), ('stock_adjustment', 'CORRECTION', 'Correction', false), ('stock_adjustment', 'OPENING', 'Opening stock', false),
    ('stock_adjustment', 'TRANSFER', 'Transfer', false), ('stock_adjustment', 'AUDIT', 'Stock count', false), ('stock_adjustment', 'OTHER', 'Other', false),
    ('mr_purpose', 'PRICE_INCREASE', 'Price increase expected', false), ('mr_purpose', 'BULK_DISCOUNT', 'Bulk discount', false), ('mr_purpose', 'SAFETY_STOCK', 'Safety stock', false),
    ('mr_purpose', 'LONG_LEAD_TIME', 'Long lead time', false), ('mr_purpose', 'REORDER_LEVEL', 'Reorder level', false), ('mr_purpose', 'MRP', 'Material Planning', false),
    ('mr_purpose', 'OTHER', 'Other', true),
    ('mr_supplementary', 'WASTAGE', 'Wastage (extra sheets for make-ready / spoilage)', false), ('mr_supplementary', 'ORDER_INCREASE', 'Order increase', false),
    ('mr_supplementary', 'OTHER', 'Other extra requirement', true),
    ('grn_reject', 'GSM_NOT_MATCHING', 'GSM not matching', false), ('grn_reject', 'SIZE_INCORRECT', 'Size incorrect', false), ('grn_reject', 'PHYSICAL_DAMAGE', 'Physical damage', false),
    ('grn_reject', 'WRONG_SHADE', 'Wrong shade / colour', false), ('grn_reject', 'MOISTURE_HIGH', 'Moisture content high', false), ('grn_reject', 'POOR_SURFACE', 'Poor surface quality', false),
    ('grn_reject', 'WRONG_BRAND', 'Wrong brand', false), ('grn_reject', 'EXPIRED', 'Expired', false), ('grn_reject', 'QUANTITY_MISMATCH', 'Quantity mismatch', false),
    ('grn_reject', 'OTHER', 'Other', true),
    ('fg_write_off', 'DAMAGED', 'Damaged in store', false), ('fg_write_off', 'REJECTED', 'Rejected at QC, not reworked', false), ('fg_write_off', 'OBSOLETE', 'Obsolete artwork', false),
    ('fg_write_off', 'COUNT_SHORT', 'Counted short', false), ('fg_write_off', 'OTHER', 'Other', true),
    ('customer_return', 'TRANSIT_DAMAGE', 'Damaged in transit', false), ('customer_return', 'QUALITY', 'Quality complaint', false),
    ('customer_return', 'WRONG_PRODUCT', 'Wrong product or artwork', false), ('customer_return', 'EXCESS', 'More than ordered', false), ('customer_return', 'OTHER', 'Other', true),
    ('supply_reassign', 'URGENT_ORDER', 'Urgent order for the client', false), ('supply_reassign', 'EARLIER_DELIVERY', 'This job delivers earlier', false),
    ('supply_reassign', 'OTHER_JOB_ON_HOLD', 'The other job is on hold', false), ('supply_reassign', 'OTHER', 'Other', true)
  ) AS s(kind, code, label, needs_note)
  WHERE NOT EXISTS (SELECT 1 FROM "reasons" r WHERE r.tenant_id = t.id AND r.kind = s.kind)
  ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- 2. A name or code a document kept that its master lacks: added inactive (the document keeps it, nothing new is offered it).
--    A stock adjustment, customer return or purchase return line must have its reason: one kept blank takes the kind's
--    OTHER (added inactive here if the company's list has none)
INSERT INTO "process_options" ("tenant_id", "kind", "name", "status")
  SELECT DISTINCT ON (u.tenant_id, u.kind, lower(u.name)) u.tenant_id, u.kind, u.name, 0 FROM (
    SELECT tenant_id, 'box_style' AS kind, btrim("box_style") AS name FROM "sales_order_bookings"
    UNION ALL SELECT tenant_id, 'label_type', btrim("label_type") FROM "sales_order_bookings"
    UNION ALL SELECT tenant_id, 'box_style', btrim("box_style") FROM "products"
    UNION ALL SELECT a.tenant_id, 'nvz', btrim(x) FROM "artworks" a CROSS JOIN LATERAL unnest(a."nvz") AS x WHERE lower(btrim(x)) NOT IN ('no', 'other')
  ) u
  WHERE nullif(u.name, '') IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM "process_options" o WHERE o.tenant_id = u.tenant_id AND o.kind = u.kind AND lower(o.name) = lower(u.name))
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "reasons" ("tenant_id", "kind", "code", "label", "status")
  SELECT DISTINCT ON (u.tenant_id, u.kind, upper(u.code)) u.tenant_id, u.kind, upper(u.code), initcap(replace(lower(u.code), '_', ' ')), 0 FROM (
    SELECT tenant_id, 'fg_write_off' AS kind, btrim("reason_code") AS code FROM "fg_moves"
    UNION ALL SELECT tenant_id, 'stock_adjustment', coalesce(nullif(btrim("reason_code"), ''), 'OTHER') FROM "stock_adjustments"
    UNION ALL SELECT tenant_id, 'customer_return', coalesce(nullif(btrim("reason_code"), ''), 'OTHER') FROM "customer_returns"
    UNION ALL SELECT tenant_id, CASE WHEN "mr_type" = 'supplementary' THEN 'mr_supplementary' ELSE 'mr_purpose' END, btrim("purpose_category") FROM "material_requisitions"
    UNION ALL SELECT tenant_id, 'grn_reject', btrim("rejection_reason") FROM "grn_inspection_lines"
    UNION ALL SELECT tenant_id, 'grn_reject', coalesce(nullif(btrim("rejection_reason"), ''), 'OTHER') FROM "purchase_return_lines"
  ) u
  WHERE nullif(u.code, '') IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM "reasons" r WHERE r.tenant_id = u.tenant_id AND r.kind = u.kind AND upper(r.code) = upper(u.code))
  ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- 3. Process Options by id
ALTER TABLE "sales_order_bookings" ADD COLUMN "box_style_id" uuid;
--> statement-breakpoint
ALTER TABLE "sales_order_bookings" ADD COLUMN "label_type_id" uuid;
--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "box_style_id" uuid;
--> statement-breakpoint
ALTER TABLE "artworks" ADD COLUMN "nvz_none" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "artworks" ADD COLUMN "nvz_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;
--> statement-breakpoint
UPDATE "sales_order_bookings" s SET "box_style_id" = o.id FROM "process_options" o
  WHERE o.tenant_id = s.tenant_id AND o.kind = 'box_style' AND lower(o.name) = lower(btrim(s."box_style"));
--> statement-breakpoint
UPDATE "sales_order_bookings" s SET "label_type_id" = o.id FROM "process_options" o
  WHERE o.tenant_id = s.tenant_id AND o.kind = 'label_type' AND lower(o.name) = lower(btrim(s."label_type"));
--> statement-breakpoint
UPDATE "products" p SET "box_style_id" = o.id FROM "process_options" o
  WHERE o.tenant_id = p.tenant_id AND o.kind = 'box_style' AND lower(o.name) = lower(btrim(p."box_style"));
--> statement-breakpoint
-- An ArtWork's NVZ as the form keeps it (checkNvz): its areas by id, Other's words, or "No" alone. Blank words are none.
-- Each case:
--   No alone, words or none            → No (words left from an earlier Other are dropped: No stands alone)
--   No with Other and words            → Other with its words (No can't stand with others)
--   No with Other, no words            → No
--   No with areas                      → the areas (and Other's words, if Other was chosen with words)
--   Other with words (areas or not)    → the areas and Other with its words
--   Other without words, No not chosen → the areas and Other as 'Not described' (said, the words were never given)
--   words without Other or No          → Other with those words
--   nothing                            → nothing said
UPDATE "artworks" a SET
  "other_nvz" = x.other,
  "nvz_ids" = x.ids,
  "nvz_none" = x.has_no AND cardinality(x.ids) = 0 AND x.other IS NULL
  FROM (
    SELECT y.id, y.has_no, y.ids,
      CASE WHEN y.words IS NOT NULL AND (y.has_other OR NOT y.has_no) THEN y.words
        WHEN y.has_other AND NOT y.has_no THEN 'Not described' END AS other
    FROM (
      SELECT w.id,
        EXISTS (SELECT 1 FROM unnest(w."nvz") AS v WHERE lower(btrim(v)) = 'no') AS has_no,
        EXISTS (SELECT 1 FROM unnest(w."nvz") AS v WHERE lower(btrim(v)) = 'other') AS has_other,
        nullif(btrim(w."other_nvz"), '') AS words,
        ARRAY(SELECT o.id FROM "process_options" o WHERE o.tenant_id = w.tenant_id AND o.kind = 'nvz'
          AND lower(o.name) IN (SELECT lower(btrim(v)) FROM unnest(w."nvz") AS v WHERE lower(btrim(v)) NOT IN ('no', 'other')) ORDER BY o.name) AS ids
      FROM "artworks" w
    ) y
  ) x
  WHERE x.id = a.id;
--> statement-breakpoint
ALTER TABLE "sales_order_bookings" ADD CONSTRAINT "sales_order_bookings_box_style_fk" FOREIGN KEY ("tenant_id","box_style_id") REFERENCES "public"."process_options"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "sales_order_bookings" ADD CONSTRAINT "sales_order_bookings_label_type_fk" FOREIGN KEY ("tenant_id","label_type_id") REFERENCES "public"."process_options"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_box_style_fk" FOREIGN KEY ("tenant_id","box_style_id") REFERENCES "public"."process_options"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "artworks" ADD CONSTRAINT "artworks_nvz_none" CHECK (not "artworks"."nvz_none" or (cardinality("artworks"."nvz_ids") = 0 and "artworks"."other_nvz" is null));
--> statement-breakpoint

-- 4. Reasons by id
ALTER TABLE "fg_moves" ADD COLUMN "reason_id" uuid;
--> statement-breakpoint
ALTER TABLE "stock_adjustments" ADD COLUMN "reason_id" uuid;
--> statement-breakpoint
ALTER TABLE "customer_returns" ADD COLUMN "reason_id" uuid;
--> statement-breakpoint
ALTER TABLE "material_requisitions" ADD COLUMN "purpose_reason_id" uuid;
--> statement-breakpoint
ALTER TABLE "grn_inspection_lines" ADD COLUMN "rejection_reason_id" uuid;
--> statement-breakpoint
ALTER TABLE "purchase_return_lines" ADD COLUMN "rejection_reason_id" uuid;
--> statement-breakpoint
ALTER TABLE "supply_moves" ADD COLUMN "reason_id" uuid;
--> statement-breakpoint
ALTER TABLE "supply_moves" ADD COLUMN "note" text;
--> statement-breakpoint
UPDATE "fg_moves" t SET "reason_id" = r.id FROM "reasons" r WHERE r.tenant_id = t.tenant_id AND r.kind = 'fg_write_off' AND upper(r.code) = upper(btrim(t."reason_code"));
--> statement-breakpoint
UPDATE "stock_adjustments" t SET "reason_id" = r.id FROM "reasons" r WHERE r.tenant_id = t.tenant_id AND r.kind = 'stock_adjustment' AND upper(r.code) = upper(coalesce(nullif(btrim(t."reason_code"), ''), 'OTHER'));
--> statement-breakpoint
UPDATE "customer_returns" t SET "reason_id" = r.id FROM "reasons" r WHERE r.tenant_id = t.tenant_id AND r.kind = 'customer_return' AND upper(r.code) = upper(coalesce(nullif(btrim(t."reason_code"), ''), 'OTHER'));
--> statement-breakpoint
UPDATE "material_requisitions" t SET "purpose_reason_id" = r.id FROM "reasons" r WHERE r.tenant_id = t.tenant_id
  AND r.kind = CASE WHEN t."mr_type" = 'supplementary' THEN 'mr_supplementary' ELSE 'mr_purpose' END AND upper(r.code) = upper(btrim(t."purpose_category"));
--> statement-breakpoint
UPDATE "grn_inspection_lines" t SET "rejection_reason_id" = r.id FROM "reasons" r WHERE r.tenant_id = t.tenant_id AND r.kind = 'grn_reject' AND upper(r.code) = upper(btrim(t."rejection_reason"));
--> statement-breakpoint
UPDATE "purchase_return_lines" t SET "rejection_reason_id" = r.id FROM "reasons" r WHERE r.tenant_id = t.tenant_id AND r.kind = 'grn_reject' AND upper(r.code) = upper(coalesce(nullif(btrim(t."rejection_reason"), ''), 'OTHER'));
--> statement-breakpoint
-- Incoming material taken: "<label>" or "<label>: <note>" (the reason's words then the note), else the note alone (a reason needing a note kept only that)
UPDATE "supply_moves" t SET "reason_id" = x.reason_id, "note" = nullif(btrim(substr(t."reason", x.len + 2)), '') FROM (
  SELECT DISTINCT ON (m.id) m.id, r.id AS reason_id, length(r.label) AS len FROM "supply_moves" m JOIN "reasons" r ON r.tenant_id = m.tenant_id AND r.kind = 'supply_reassign'
    AND (lower(m."reason") = lower(r.label) OR left(lower(m."reason"), length(r.label) + 1) = lower(r.label) || ':')
  ORDER BY m.id, length(r.label) DESC
) x WHERE x.id = t.id;
--> statement-breakpoint
UPDATE "supply_moves" SET "note" = "reason" WHERE "reason_id" IS NULL AND nullif(btrim("reason"), '') IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "stock_adjustments" ALTER COLUMN "reason_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "customer_returns" ALTER COLUMN "reason_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "purchase_return_lines" ALTER COLUMN "rejection_reason_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "fg_moves" ADD CONSTRAINT "fg_moves_reason_fk" FOREIGN KEY ("tenant_id","reason_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_reason_fk" FOREIGN KEY ("tenant_id","reason_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "customer_returns" ADD CONSTRAINT "customer_returns_reason_fk" FOREIGN KEY ("tenant_id","reason_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "material_requisitions" ADD CONSTRAINT "material_requisitions_purpose_fk" FOREIGN KEY ("tenant_id","purpose_reason_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "grn_inspection_lines" ADD CONSTRAINT "grn_inspection_lines_reason_fk" FOREIGN KEY ("tenant_id","rejection_reason_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "purchase_return_lines" ADD CONSTRAINT "purchase_return_lines_reason_fk" FOREIGN KEY ("tenant_id","rejection_reason_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "supply_moves" ADD CONSTRAINT "supply_moves_reason_fk" FOREIGN KEY ("tenant_id","reason_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint

-- 5. The old text columns go (every reader and writer now uses the ids)
ALTER TABLE "sales_order_bookings" DROP COLUMN "box_style";
--> statement-breakpoint
ALTER TABLE "sales_order_bookings" DROP COLUMN "label_type";
--> statement-breakpoint
ALTER TABLE "products" DROP COLUMN "box_style";
--> statement-breakpoint
ALTER TABLE "artworks" DROP COLUMN "nvz";
--> statement-breakpoint
ALTER TABLE "fg_moves" DROP COLUMN "reason_code";
--> statement-breakpoint
ALTER TABLE "stock_adjustments" DROP COLUMN "reason_code";
--> statement-breakpoint
ALTER TABLE "customer_returns" DROP COLUMN "reason_code";
--> statement-breakpoint
ALTER TABLE "material_requisitions" DROP COLUMN "purpose_category";
--> statement-breakpoint
ALTER TABLE "grn_inspection_lines" DROP COLUMN "rejection_reason";
--> statement-breakpoint
ALTER TABLE "purchase_return_lines" DROP COLUMN "rejection_reason";
--> statement-breakpoint
ALTER TABLE "supply_moves" DROP COLUMN "reason";
