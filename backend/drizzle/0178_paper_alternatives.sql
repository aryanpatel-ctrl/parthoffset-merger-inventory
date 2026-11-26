-- Owner 2026-11-23: Review › Stock ▸ lists the other papers of the line's Paper Type in stock (all FBB for an FBB line);
-- one taken is its own MR line, linked to the line it stands in for, and follows that line's decision. Why another paper
-- is used is a Reasons master kind.
ALTER TABLE "mr_lines" ADD COLUMN "alternative_of" uuid;--> statement-breakpoint
ALTER TABLE "mr_lines" ADD CONSTRAINT "mr_lines_alternative_fk" FOREIGN KEY ("tenant_id", "alternative_of") REFERENCES "mr_lines"("tenant_id", "id") ON DELETE cascade;--> statement-breakpoint
ALTER TABLE "reasons" DROP CONSTRAINT "reasons_kind";--> statement-breakpoint
ALTER TABLE "reasons" ADD CONSTRAINT "reasons_kind" CHECK ("kind" = any(array['waste', 'downtime', 'qc_reject', 'close_short', 'reprint', 'grn_reject', 'rate_change', 'gsm_change', 'stock_adjustment', 'grn_variance', 'mr_purpose', 'mr_supplementary', 'order_close', 'quantity_change', 'process_change', 'artwork_change', 'approval_cancel', 'step_edit', 'die_drawing_change', 'extra_plate', 'record_cancel', 'fg_write_off', 'customer_return', 'mr_cut', 'paper_alternative']::text[]));
