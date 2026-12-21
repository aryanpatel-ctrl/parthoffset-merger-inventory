-- Owner 2026-12-04 ("why not show all the information"): a run on the machine keeps who ended it and how (paused,
-- completed, handed over, paused for an urgent card, stopped by a downtime), as it keeps who started it
ALTER TABLE "operation_card_timers" ADD COLUMN "ended_by" uuid;--> statement-breakpoint
ALTER TABLE "operation_card_timers" ADD COLUMN "ended_how" text;--> statement-breakpoint
ALTER TABLE "operation_card_timers" ADD CONSTRAINT "operation_card_timers_ended_how" CHECK ("ended_how" is null or "ended_how" in ('pause', 'complete', 'handover', 'urgent', 'downtime'));
