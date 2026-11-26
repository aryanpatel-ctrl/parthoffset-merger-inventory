-- Owner 2026-11-23: the Review line's Stock ▸ popup decides the line: approve so much of what was asked (800 of 1000),
-- so much from stock, the rest bought. The quantity chosen before the approval is kept on the line (the approval must be
-- for it), and why less than asked is approved is a Reasons master kind.
ALTER TABLE "mr_lines" ADD COLUMN "review_qty" numeric(18, 3);--> statement-breakpoint
ALTER TABLE "reasons" DROP CONSTRAINT "reasons_kind";--> statement-breakpoint
ALTER TABLE "reasons" ADD CONSTRAINT "reasons_kind" CHECK ("kind" = any(array['waste', 'downtime', 'qc_reject', 'close_short', 'reprint', 'grn_reject', 'rate_change', 'gsm_change', 'stock_adjustment', 'grn_variance', 'mr_purpose', 'mr_supplementary', 'order_close', 'quantity_change', 'process_change', 'artwork_change', 'approval_cancel', 'step_edit', 'die_drawing_change', 'extra_plate', 'record_cancel', 'fg_write_off', 'customer_return', 'mr_cut']::text[]));
