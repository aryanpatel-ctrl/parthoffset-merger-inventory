-- Owner 2026-11-21: what the forms offer comes from the masters, and every role picks from them (the pickers every role
-- holds, EVERY_ROLE_RIGHTS: a moved role got them from the data move). The masters added since: the emboss and foil
-- types, the box styles, the NVZ areas (Process Options) and the reasons a form offers (Reasons) — each role holding the
-- pickers gets theirs.
UPDATE "roles" SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest("permissions" || ARRAY['emboss_type_pick', 'foil_type_pick', 'box_style_pick', 'nvz_pick', 'reason_pick']::text[]) AS p
), "updated_at" = now()
WHERE 'user_pick' = any("permissions")
  AND NOT ("permissions" @> ARRAY['emboss_type_pick', 'foil_type_pick', 'box_style_pick', 'nvz_pick', 'reason_pick']::text[]);
