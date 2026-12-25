-- Owner 2026-12-24: in house or at a job worker, and the machine or job worker, are chosen when a step starts on the
-- floor, not on the Job Plan. Its steps keep the process, the order, the yield and setup loss and the quantities.
ALTER TABLE "job_plan_steps" DROP CONSTRAINT "job_plan_steps_machine_fk";
--> statement-breakpoint
DROP INDEX "job_plan_steps_machine_fk_idx";
--> statement-breakpoint
ALTER TABLE "job_plan_steps" DROP CONSTRAINT "job_plan_steps_modes";
--> statement-breakpoint
ALTER TABLE "job_plan_steps" DROP COLUMN "machine_id";
--> statement-breakpoint
ALTER TABLE "job_plan_steps" DROP COLUMN "mode";
--> statement-breakpoint
ALTER TABLE "job_plan_steps" DROP COLUMN "allowed_mode";
