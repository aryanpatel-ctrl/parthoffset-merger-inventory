-- Owner 2026-12-04: a machine fault spoils sheets (a reason for waste above the allowance, beside Paper defect): added to
-- every company that already keeps its own waste reasons (one still on the starting list gets it from the code)
INSERT INTO "reasons" ("tenant_id", "kind", "code", "label")
SELECT DISTINCT r."tenant_id", 'waste', 'MACHINE_FAULT', 'Machine fault' FROM "reasons" r WHERE r."kind" = 'waste'
ON CONFLICT ("tenant_id", "kind", "code") DO NOTHING;
