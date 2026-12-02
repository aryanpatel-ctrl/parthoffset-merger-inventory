-- Production Planning Phase 2 (owner 2026-12-01; ERPNext: Job Card › Time Logs, From Time and To Time): an Operation
-- Card's entry may carry when it ran. Given, it is checked against the workstation's other runs and entries (its Job
-- Capacity) and the operator's ("From Time and To Time of … is overlapping with …"); its running minutes come from it when
-- none are typed. Both or neither; to after from
ALTER TABLE "operation_card_rows" ADD COLUMN IF NOT EXISTS "from_time" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "operation_card_rows" ADD COLUMN IF NOT EXISTS "to_time" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "operation_card_rows" DROP CONSTRAINT IF EXISTS "operation_card_rows_time_log";
--> statement-breakpoint
ALTER TABLE "operation_card_rows" ADD CONSTRAINT "operation_card_rows_time_log" CHECK (("operation_card_rows"."from_time" is null) = ("operation_card_rows"."to_time" is null) and ("operation_card_rows"."to_time" is null or "operation_card_rows"."to_time" > "operation_card_rows"."from_time"));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_card_rows_time_log" ON "operation_card_rows" ("tenant_id", "machine_id", "from_time") WHERE "from_time" IS NOT NULL;
