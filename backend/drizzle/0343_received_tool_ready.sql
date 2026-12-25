-- Mark Received means ready (owner 2026-12-25): a die, emboss or foils block, or plate set received from its process
-- step is Ready at once; tools.received_inspection now defaults to off (turned on in Settings, a new tool is
-- inspected first again). A returned tool is still inspected. Tools received before this, still To Inspect and never
-- issued (their only move is registered), are made Ready, with that move kept in their history
WITH waiting AS (
  SELECT t.id, t.tenant_id FROM "tools" t
  WHERE t.condition = 'inspect' AND t.status = 1
    AND NOT EXISTS (SELECT 1 FROM "tool_moves" m WHERE m.tool_id = t.id AND m.action <> 'registered')
), made AS (
  UPDATE "tools" t SET condition = 'ready', updated_at = now() FROM waiting w WHERE t.id = w.id RETURNING t.id, t.tenant_id
)
INSERT INTO "tool_moves" (tenant_id, tool_id, action, from_condition, to_condition, note)
SELECT tenant_id, id, 'inspect_ok', 'inspect', 'ready', 'Received is ready (owner 2026-12-25)' FROM made;
