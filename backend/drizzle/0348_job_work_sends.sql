-- What goes with a process's job work (owner 2026-12-26): the things the Process Master lists for it (an approved sample,
-- a colour proof, a cutting guide), each how many, its unit and whether it comes back; every new job work draft of the
-- process starts with them on its challan (changed there)
ALTER TABLE "operation_types" ADD COLUMN "job_work_sends" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "operation_types" ADD CONSTRAINT "operation_types_job_work_sends" CHECK (jsonb_typeof("operation_types"."job_work_sends") = 'array' and jsonb_array_length("operation_types"."job_work_sends") <= 20);
