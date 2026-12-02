-- The ArtWork's prepress checks (were a list in the code, artwork-rules PREPRESS_CHECKS) come from Master › Process Options
-- › Prepress check. An option of this kind keeps a code that never changes (an ArtWork keeps its done checks by it, so a
-- renamed check stays done); each company is given today's seven under their keys, and a role gets the kind's rights as
-- it holds the box style's (as 0174 did for the label type).
ALTER TABLE "process_options" ADD COLUMN "code" text;
--> statement-breakpoint
CREATE UNIQUE INDEX "process_options_tenant_kind_code" ON "process_options" USING btree ("tenant_id", "kind", "code") WHERE "code" is not null;
--> statement-breakpoint
INSERT INTO "process_options" ("tenant_id", "kind", "code", "name")
  SELECT t.tenant_id, 'prepress_check', c.code, c.name FROM (SELECT DISTINCT tenant_id FROM "categories") t
  CROSS JOIN (VALUES ('dieline', 'Dieline'), ('dimensions', 'Dimensions'), ('bleed', 'Bleed and safety'), ('colours', 'CMYK and special colours'),
    ('resolution', 'Image resolution'), ('fonts_barcode', 'Fonts and barcode'), ('overprint', 'Overprint and trapping')) AS c(code, name)
  WHERE NOT EXISTS (SELECT 1 FROM "process_options" o WHERE o.tenant_id = t.tenant_id AND o.kind = 'prepress_check' AND (o.code = c.code OR lower(o.name) = lower(c.name)));
--> statement-breakpoint
UPDATE "roles" r SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest(r."permissions" || ARRAY(
    SELECT 'prepress_check_' || substr(x, length('box_style_') + 1) FROM unnest(r."permissions") AS x WHERE x LIKE 'box\_style\_%'
  )) AS p
), "updated_at" = now()
WHERE EXISTS (SELECT 1 FROM unnest(r."permissions") AS x WHERE x LIKE 'box\_style\_%');
