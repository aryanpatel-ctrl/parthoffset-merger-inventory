-- Minimum transfer quantity (owner 2026-12-21, plan.txt step 3: each process's "Partial transfer permission" and
-- "Minimum transfer quantity"). A process sending its accepted output on in part batches sends at least this much at
-- a time (in the step's unit out); its last batch, once the step is completed, may be less. None: any quantity.
ALTER TABLE "operation_requirements" ADD COLUMN "min_transfer" numeric(14, 3);--> statement-breakpoint
ALTER TABLE "operation_requirements" ADD CONSTRAINT "operation_requirements_min_transfer" CHECK ("min_transfer" is null or "min_transfer" > 0);
