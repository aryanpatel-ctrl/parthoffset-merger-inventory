-- Start checks the run size (owner 2026-12-20, plan.txt rule 5: "production cannot start without sufficient eligible input
-- for the intended run"; one sheet on the floor never authorises a 1,000-sheet run): each machine run keeps the input it
-- was started for, in the step's unit in; null: a run started before, or over the API without one
ALTER TABLE "operation_card_timers" ADD COLUMN "run_size" numeric(14, 3);--> statement-breakpoint
ALTER TABLE "operation_card_timers" ADD CONSTRAINT "operation_card_timers_run_size" CHECK ("run_size" is null or "run_size" > 0);
