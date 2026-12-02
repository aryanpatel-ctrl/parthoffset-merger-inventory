-- Stock Reservation on the Work Order (production-planning BUILD-PLAN Phase 4, 2026-12-01; ERPNext: the Work Order's
-- Stock Reservation group, Reserve / Unreserve): a job MR line can give up its hold ("Unreserve", with a reason). Holds
-- stay derived (ReservationService): a line released holds only its own goods (bought and received for it), as a stopped
-- job's lines do (owner 2026-11-17, decision 2), until "Reserve" puts it back in the queue, behind the lines holding now
-- (the first held keeps it). Who released it and when, and why, are kept on the line; each change is in its MR's hold
-- history. None released: as before
ALTER TABLE "mr_lines" ADD COLUMN IF NOT EXISTS "hold_released_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mr_lines" ADD COLUMN IF NOT EXISTS "hold_released_by" uuid;--> statement-breakpoint
ALTER TABLE "mr_lines" ADD COLUMN IF NOT EXISTS "hold_release_reason" text;--> statement-breakpoint
ALTER TABLE "mr_lines" DROP CONSTRAINT IF EXISTS "mr_lines_hold_release";--> statement-breakpoint
ALTER TABLE "mr_lines" ADD CONSTRAINT "mr_lines_hold_release" CHECK (("mr_lines"."hold_released_at" is null) = ("mr_lines"."hold_release_reason" is null) and ("mr_lines"."hold_release_reason" is null or length(btrim("mr_lines"."hold_release_reason")) >= 3));
