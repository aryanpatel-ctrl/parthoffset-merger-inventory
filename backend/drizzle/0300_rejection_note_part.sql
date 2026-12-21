-- Rework straight from QC (owner 2026-12-15: "make it easy and productive", the flowchart's Rework → Rework Execution):
-- an in-process check's rework bucket starts its rework card with one button (Start rework), no Rejection Note to fill;
-- the Rejection Note decides only its rejected (scrap or waste). Each note says which part of its check it decides:
-- 'rework' (made by Start rework, submitted at once: its corrective card) or 'rejected'; null: the whole check (notes made
-- before, and job work inwards' notes)
ALTER TABLE "rejection_notes" ADD COLUMN "part" text;
--> statement-breakpoint
ALTER TABLE "rejection_notes" ADD CONSTRAINT "rejection_notes_part" CHECK ("part" is null or ("part" in ('rejected', 'rework') and "check_id" is not null));
