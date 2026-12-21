-- Owner 2026-12-04: a Subcontracting Receipt row says what did not come back and will not (the job worker's own waste):
-- Short Qty = sent − received, counted as the step's waste; its own inward on the challan
ALTER TABLE "subcontracting_receipt_items" ADD COLUMN "short_qty" numeric(18, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "subcontracting_receipt_items" ADD COLUMN "short_inward_no" integer;
