-- The pieces a job's last step gave beyond its order and its overs (owner 2026-12-13: 599 packed pieces vanished when the
-- job completed): its last receipt takes them into finished goods with the order's stock (not counted as received), kept here with their posting
ALTER TABLE "production_receipts" ADD COLUMN "extra_pieces" numeric(14, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "production_receipts" ADD COLUMN "extra_doc_id" uuid;
