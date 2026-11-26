-- Owner 2026-11-21: "all the thing from the master". The box styles (SOB and product) and the ArtWork's NVZ areas were
-- lists in the code: they are Process Options kinds box_style and nvz, each company given today's list, and any box
-- style its SOBs or products already have (so nothing it has is refused). "No" and "Other" on the NVZ stay the form's
-- own choices (none, typed), never an area.
INSERT INTO "process_options" ("tenant_id", "kind", "name")
  SELECT t.tenant_id, 'box_style', b.name FROM (SELECT DISTINCT tenant_id FROM "categories") t
  CROSS JOIN (VALUES ('RTI'), ('Auto Lock Bottom'), ('Crash Lock Bottom'), ('Universal'), ('Mailer Box'), ('Other')) AS b(name)
  WHERE NOT EXISTS (SELECT 1 FROM "process_options" o WHERE o.tenant_id = t.tenant_id AND o.kind = 'box_style' AND lower(o.name) = lower(b.name));--> statement-breakpoint
INSERT INTO "process_options" ("tenant_id", "kind", "name")
  SELECT DISTINCT ON (u.tenant_id, lower(u.name)) u.tenant_id, 'box_style', u.name FROM (
    SELECT tenant_id, trim(box_style) AS name FROM "sales_order_bookings" WHERE coalesce(trim(box_style), '') <> ''
    UNION ALL SELECT tenant_id, trim(box_style) FROM "products" WHERE coalesce(trim(box_style), '') <> ''
  ) u
  WHERE NOT EXISTS (SELECT 1 FROM "process_options" o WHERE o.tenant_id = u.tenant_id AND o.kind = 'box_style' AND lower(o.name) = lower(u.name));--> statement-breakpoint
INSERT INTO "process_options" ("tenant_id", "kind", "name")
  SELECT t.tenant_id, 'nvz', n.name FROM (SELECT DISTINCT tenant_id FROM "categories") t
  CROSS JOIN (VALUES ('Batch No'), ('Side Pesting'), ('Bottom Pesting'), ('Flap Overseal')) AS n(name)
  WHERE NOT EXISTS (SELECT 1 FROM "process_options" o WHERE o.tenant_id = t.tenant_id AND o.kind = 'nvz' AND lower(o.name) = lower(n.name));
