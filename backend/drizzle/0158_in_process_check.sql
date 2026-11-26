-- A process whose output waits for an accepted in-process quality check (owner 2026-11-21; ERPNext: the operation's
-- Quality Inspection Required): the Process Master's tick, off unless the factory sets it
ALTER TABLE "operation_requirements" ADD COLUMN "in_process_check" boolean DEFAULT false NOT NULL;
