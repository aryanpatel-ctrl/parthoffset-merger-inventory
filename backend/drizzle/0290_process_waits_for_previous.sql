-- A process that waits for the step before it to finish (owner 2026-12-13, the workflow PDF's "for a sequential route,
-- wait for full completion"): it takes nothing until that step has its final entry. Off: steps overlap, as before
ALTER TABLE "operation_requirements" ADD COLUMN "waits_for_previous" boolean DEFAULT false NOT NULL;
