-- Owner 2026-11-22: Material Planning's requisitions carry their own purpose "Material Planning" (code MRP, made by the
-- platform, never picked on a form), no longer "Other" (refused once a company had no active Other). A company that
-- already keeps its own purposes gets it beside them.
INSERT INTO "reasons" ("tenant_id", "kind", "code", "label", "needs_note")
  SELECT DISTINCT r.tenant_id, 'mr_purpose', 'MRP', 'Material Planning', false FROM "reasons" r WHERE r.kind = 'mr_purpose'
  ON CONFLICT DO NOTHING;
