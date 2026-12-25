-- Rev3 §01 step 03 (owner 2026-12-24, baby step 4): the prepress check is required: a design goes to the client, or is
-- approved by us, only with every check of Master › Process Options › Prepress check done (dieline, dimensions, bleed,
-- colours, image resolution, fonts and barcode, overprint). The setting artwork.prepress_required, off by default, is
-- turned on for each tenant (a value already set there stays); Settings turns it off again where wanted
INSERT INTO "settings" (tenant_id, company_id, plant_id, key, value)
SELECT t.id, NULL, NULL, 'artwork.prepress_required', 'true'::jsonb
FROM "tenants" t
WHERE NOT EXISTS (SELECT 1 FROM "settings" s WHERE s.tenant_id = t.id AND s.company_id IS NULL AND s.plant_id IS NULL AND s.key = 'artwork.prepress_required');
