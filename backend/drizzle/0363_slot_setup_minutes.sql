-- A planned slot keeps its setup (make-ready) minutes apart from its run minutes (the architecture flow, scheduling:
-- setup time and run time). Run = minutes - setup_minutes. Slots placed before this keep null: only their total is known
ALTER TABLE "schedule_slots" ADD COLUMN "setup_minutes" integer;--> statement-breakpoint
ALTER TABLE "schedule_slots" ADD CONSTRAINT "schedule_slots_setup" CHECK ("schedule_slots"."setup_minutes" is null or ("schedule_slots"."setup_minutes" >= 0 and "schedule_slots"."setup_minutes" <= "schedule_slots"."minutes"));
