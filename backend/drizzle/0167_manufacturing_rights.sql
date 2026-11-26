-- Owner 2026-11-22 (the ERPNext check: Quality Inspection on its own role): passing finished goods, passing a step's
-- in-process check and closing a job each have their own right (fgQc_decide, processQc_decide, productionJob_close),
-- apart from entering production. So nobody loses what they do today, every role that may work on Job Cards
-- (jobcardgenerate_update) gets them now; the owner takes them off where the work is to be split (Roles screen).
UPDATE "roles" SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest("permissions" || ARRAY['fgQc_decide', 'processQc_decide', 'productionJob_close']::text[]) AS p
), "updated_at" = now()
WHERE 'jobcardgenerate_update' = any("permissions")
  AND NOT ("permissions" @> ARRAY['fgQc_decide', 'processQc_decide', 'productionJob_close']::text[]);
