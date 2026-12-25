-- The flow from the owner (2026-12-25): every process is checked by QC. In house its first sheet passes QC before the
-- run goes on, and each lot it makes (an output entry, or a receipt from a job worker) is checked before the next
-- process takes it. The setting manufacturing.qc.every_process (off by default) is turned on for each tenant; Settings
-- turns it off again, then each process asks only what the Process Master ticks.
INSERT INTO "settings" (tenant_id, company_id, plant_id, key, value)
SELECT t.id, NULL, NULL, 'manufacturing.qc.every_process', 'true'::jsonb
FROM "tenants" t
WHERE NOT EXISTS (SELECT 1 FROM "settings" s WHERE s.tenant_id = t.id AND s.company_id IS NULL AND s.plant_id IS NULL AND s.key = 'manufacturing.qc.every_process');
--> statement-breakpoint
-- A process without an in-process check list gets a simple one: one Pass / Fail point (Master › QC Check Lists
-- changes it), so its QC can be recorded
WITH missing AS (
  SELECT o.tenant_id, o.code, o.label FROM "operation_types" o
  WHERE o.status = 1
    AND NOT EXISTS (SELECT 1 FROM "qc_check_lists" l WHERE l.tenant_id = o.tenant_id AND l.stage = 'in_process' AND l.operation = o.code AND l.status = 1)
), named AS (
  SELECT m.tenant_id, m.code,
    CASE WHEN EXISTS (SELECT 1 FROM "qc_check_lists" l WHERE l.tenant_id = m.tenant_id AND lower(l.name) = lower(m.label || ' in-process QC'))
      THEN m.label || ' in-process QC (' || m.code || ')' ELSE m.label || ' in-process QC' END AS name
  FROM missing m
), made AS (
  INSERT INTO "qc_check_lists" (tenant_id, name, stage, operation, category_ids)
  SELECT tenant_id, name, 'in_process', code, '[]'::jsonb FROM named
  RETURNING id, tenant_id
)
INSERT INTO "qc_check_list_parameters" (tenant_id, list_id, seq, parameter, numeric)
SELECT tenant_id, id, 1, 'Output as per the job', false FROM made;
--> statement-breakpoint
-- The waste worked out from the sheets run less the good takes "Process waste" unless another reason is chosen
INSERT INTO "reasons" (tenant_id, kind, code, label, needs_note)
SELECT t.id, 'waste', 'PROCESS', 'Process waste', false
FROM "tenants" t
WHERE EXISTS (SELECT 1 FROM "reasons" r WHERE r.tenant_id = t.id AND r.kind = 'waste')
  AND NOT EXISTS (SELECT 1 FROM "reasons" r WHERE r.tenant_id = t.id AND r.kind = 'waste' AND upper(r.code) = 'PROCESS');
