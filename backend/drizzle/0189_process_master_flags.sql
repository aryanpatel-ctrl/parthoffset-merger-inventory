-- Two Process Master flags, so the code no longer names an operation (manufacturing audit 2026-11-23):
--   is_press        tools for later steps may be made while it runs, and it is planned per job (was "printing" in code)
--   default_rework  the step that reworks rejected finished goods of a job with no step of its own (was "packing")
-- Null: the platform's default (Printing, Packing), so nothing changes on the day.
ALTER TABLE "operation_requirements" ADD COLUMN "is_press" boolean;
--> statement-breakpoint
ALTER TABLE "operation_requirements" ADD COLUMN "default_rework" boolean;
