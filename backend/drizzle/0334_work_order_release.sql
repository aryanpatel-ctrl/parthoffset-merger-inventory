-- Manufacturing step 6 (owner 2026-12-24): a scheduled work order is released to stores and the shop floor after the
-- release checklist (the 40-page PDF, page 8), or taken back to scheduling with a reason
INSERT INTO "meta"."doc_type_statuses" (doc_type, status) VALUES ('WO', 'released') ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Releasing is its own right (PDF approval matrix: the production manager releases): every role that approves Job
-- Plans gets it now; taken off on the Roles screen
UPDATE "roles" SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest("permissions" || ARRAY['workOrder_release']::text[]) AS p
), "updated_at" = now()
WHERE 'jobPlan_approve' = any("permissions") AND NOT ('workOrder_release' = any("permissions"));
