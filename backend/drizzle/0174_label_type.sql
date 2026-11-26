-- Owner 2026-11-22: a label SOB's Type (Normal / Sticker) was a list in the form and was not kept. It is kept on the SOB
-- and comes from Master › Process Options › Label type, each company given today's two; a role gets the kind's rights
-- as it holds the box style's.
ALTER TABLE "sales_order_bookings" ADD COLUMN "label_type" text;--> statement-breakpoint
INSERT INTO "process_options" ("tenant_id", "kind", "name")
  SELECT t.tenant_id, 'label_type', n.name FROM (SELECT DISTINCT tenant_id FROM "categories") t
  CROSS JOIN (VALUES ('Normal'), ('Sticker')) AS n(name)
  WHERE NOT EXISTS (SELECT 1 FROM "process_options" o WHERE o.tenant_id = t.tenant_id AND o.kind = 'label_type' AND lower(o.name) = lower(n.name));--> statement-breakpoint
UPDATE "roles" r SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest(r."permissions" || ARRAY(
    SELECT 'label_type_' || substr(x, length('box_style_') + 1) FROM unnest(r."permissions") AS x WHERE x LIKE 'box\_style\_%'
  )) AS p
), "updated_at" = now()
WHERE EXISTS (SELECT 1 FROM unnest(r."permissions") AS x WHERE x LIKE 'box\_style\_%');
