-- Correct a posted entry (owner 2026-12-13, the workflow PDF's acceptance test "link the reversal and corrected posting
-- to the original, with user, timestamp and reason"): the corrected entry names the entry it replaces (reversed with it)
ALTER TABLE "operation_card_rows" ADD COLUMN "corrects_row_id" uuid;--> statement-breakpoint
ALTER TABLE "operation_card_rows" ADD CONSTRAINT "operation_card_rows_corrects_fk" FOREIGN KEY ("tenant_id","corrects_row_id") REFERENCES "public"."operation_card_rows"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "operation_card_rows_corrects_row_id_fk_idx" ON "operation_card_rows" USING btree ("tenant_id","corrects_row_id");
