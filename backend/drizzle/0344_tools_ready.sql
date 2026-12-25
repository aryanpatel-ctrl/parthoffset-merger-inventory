-- Received and returned are Ready (owner 2026-12-25): with tools.received_inspection off (the default), a tool back
-- from a job is Ready at once, as one just received is. Each active tool still To Inspect where the tenant does not
-- inspect tools (no value, or off) is made Ready, with that move kept in its history
WITH waiting AS (
  SELECT t.id, t.tenant_id FROM "tools" t
  WHERE t.condition = 'inspect' AND t.status = 1
    AND NOT EXISTS (
      SELECT 1 FROM "settings" s WHERE s.tenant_id = t.tenant_id AND s.company_id IS NULL AND s.plant_id IS NULL
        AND s.key = 'tools.received_inspection' AND s.value = 'true'::jsonb
    )
), made AS (
  UPDATE "tools" t SET condition = 'ready', updated_at = now() FROM waiting w WHERE t.id = w.id RETURNING t.id, t.tenant_id
)
INSERT INTO "tool_moves" (tenant_id, tool_id, action, from_condition, to_condition, note)
SELECT tenant_id, id, 'inspect_ok', 'inspect', 'ready', 'Received is ready (owner 2026-12-25)' FROM made;
