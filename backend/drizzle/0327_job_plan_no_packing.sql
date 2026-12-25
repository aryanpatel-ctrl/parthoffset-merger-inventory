-- Owner 2026-12-24: packing material is not managed in the platform. A Job Plan has no packing line (its Packing step
-- stays on the route): the packing lines made so far are taken off and the kind is no longer allowed.
DELETE FROM "job_plan_lines" WHERE "kind" = 'packing';
--> statement-breakpoint
ALTER TABLE "job_plan_lines" DROP CONSTRAINT "job_plan_lines_kind";
--> statement-breakpoint
ALTER TABLE "job_plan_lines" ADD CONSTRAINT "job_plan_lines_kind" CHECK ("job_plan_lines"."kind" in ('board', 'ink', 'coating', 'film', 'glue'));
