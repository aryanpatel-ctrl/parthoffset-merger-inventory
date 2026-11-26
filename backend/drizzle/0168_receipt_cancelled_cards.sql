-- Owner 2026-11-22 (the ERPNext check): a receipt that completes its job cancels the job's Operation Cards nobody
-- started and completes those worked on (a card running on a timer or paused refuses it); it keeps which, so its cancel
-- puts them back.
ALTER TABLE "production_receipts" ADD COLUMN "cancelled_opc_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "production_receipts" ADD COLUMN "completed_opc_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;
