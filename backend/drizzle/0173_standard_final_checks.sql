-- Owner 2026-11-22: the final inspection's default checks were a list in the code. Each business without a final check
-- list for every category gets one in Masters › QC Check Lists, "Standard final checks", holding the same seven checks
-- (judged by hand), so they are changed there. A business that already has such a list, or a list of that name, is left.
WITH t AS (
  SELECT id AS tenant_id FROM tenants x
  WHERE NOT EXISTS (SELECT 1 FROM qc_check_lists l WHERE l.tenant_id = x.id AND l.stage = 'final' AND l.category_ids = '[]'::jsonb)
    AND NOT EXISTS (SELECT 1 FROM qc_check_lists l WHERE l.tenant_id = x.id AND lower(l.name) = 'standard final checks')
), made AS (
  INSERT INTO qc_check_lists (tenant_id, name, stage, category_ids)
  SELECT tenant_id, 'Standard final checks', 'final', '[]'::jsonb FROM t
  RETURNING id, tenant_id
)
INSERT INTO qc_check_list_parameters (tenant_id, list_id, seq, parameter, numeric)
SELECT m.tenant_id, m.id, p.seq, p.parameter, false FROM made m
CROSS JOIN (VALUES
  (1, 'Print and colour against the OK sheet'),
  (2, 'Text, barcode and Pharmacode against the approved artwork'),
  (3, 'Size and creasing against the die drawing'),
  (4, 'Coating, lamination and foil'),
  (5, 'Gluing: glue line, bond, squareness'),
  (6, 'Count per shipper and labels'),
  (7, 'No mixed versions, no damage')
) AS p(seq, parameter);
