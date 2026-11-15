-- Manufacturing rebuild F10 (backend/docs/manufacturing-erp-flow.md): what a job was planned to cost, frozen at its
-- submit, for its cost sheet (planned against actual) and the reports
ALTER TABLE "job_card_submissions" ADD COLUMN "planned_cost" jsonb;--> statement-breakpoint
-- A receipt's material counts the floor stock (ink, glue) its steps used too (owner 2026-11-15): what of it each receipt charged
ALTER TABLE "production_receipts" ADD COLUMN "floor_value" numeric(18, 4) DEFAULT '0' NOT NULL;
