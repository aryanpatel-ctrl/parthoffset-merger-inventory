-- Owner 2026-12-02: a job's priority on the floor and the planner's order of a machine's queue (the Plant Floor board).
-- A Work Order is urgent, high, normal (every job so far) or low, with why and who set it; an Operation Card keeps its
-- place in its machine's queue as the planner dragged it (none: the queue's own order), who moved it, when and why
ALTER TABLE "job_cards" ADD COLUMN "priority" text DEFAULT 'normal' NOT NULL;
--> statement-breakpoint
ALTER TABLE "job_cards" ADD COLUMN "priority_reason" text;
--> statement-breakpoint
ALTER TABLE "job_cards" ADD COLUMN "priority_set_by" uuid;
--> statement-breakpoint
ALTER TABLE "job_cards" ADD COLUMN "priority_set_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "job_cards" ADD CONSTRAINT "job_cards_priority" CHECK ("job_cards"."priority" in ('urgent', 'high', 'normal', 'low') and ("job_cards"."priority_reason" is null or length("job_cards"."priority_reason") <= 500));
--> statement-breakpoint
ALTER TABLE "operation_cards" ADD COLUMN "queue_rank" integer;
--> statement-breakpoint
ALTER TABLE "operation_cards" ADD COLUMN "queue_moved_by" uuid;
--> statement-breakpoint
ALTER TABLE "operation_cards" ADD COLUMN "queue_moved_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "operation_cards" ADD COLUMN "queue_note" text;
--> statement-breakpoint
ALTER TABLE "operation_cards" ADD CONSTRAINT "operation_cards_queue" CHECK (("operation_cards"."queue_rank" is null or "operation_cards"."queue_rank" >= 0) and ("operation_cards"."queue_note" is null or length("operation_cards"."queue_note") <= 500));
