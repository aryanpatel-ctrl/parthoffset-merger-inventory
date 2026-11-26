-- Owner 2026-11-23: Review › Stock ▸ "Coming in": incoming material (an open PO line) promised to one job, or free, taken
-- for a more urgent job. The PO never changes: a move says how much of the PO line now counts for which MR line. Why it
-- is taken is a Reasons master kind.
CREATE TABLE "supply_moves" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"po_line_id" uuid NOT NULL,
	"from_line_id" uuid,
	"to_line_id" uuid NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"undone_at" timestamp with time zone,
	CONSTRAINT "supply_moves_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "supply_moves_quantity" CHECK ("supply_moves"."quantity" > 0)
);--> statement-breakpoint
ALTER TABLE "supply_moves" ADD CONSTRAINT "supply_moves_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_moves" ADD CONSTRAINT "supply_moves_po_line_fk" FOREIGN KEY ("tenant_id","po_line_id") REFERENCES "public"."po_lines"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_moves" ADD CONSTRAINT "supply_moves_from_fk" FOREIGN KEY ("tenant_id","from_line_id") REFERENCES "public"."mr_lines"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_moves" ADD CONSTRAINT "supply_moves_to_fk" FOREIGN KEY ("tenant_id","to_line_id") REFERENCES "public"."mr_lines"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "supply_moves_po_line" ON "supply_moves" USING btree ("tenant_id","po_line_id");--> statement-breakpoint
CREATE INDEX "supply_moves_to" ON "supply_moves" USING btree ("tenant_id","to_line_id");--> statement-breakpoint
CREATE INDEX "supply_moves_from" ON "supply_moves" USING btree ("tenant_id","from_line_id");--> statement-breakpoint
ALTER TABLE "supply_moves" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "supply_moves" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "supply_moves" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "reasons" DROP CONSTRAINT "reasons_kind";--> statement-breakpoint
ALTER TABLE "reasons" ADD CONSTRAINT "reasons_kind" CHECK ("kind" = any(array['waste', 'downtime', 'qc_reject', 'close_short', 'reprint', 'grn_reject', 'rate_change', 'gsm_change', 'stock_adjustment', 'grn_variance', 'mr_purpose', 'mr_supplementary', 'order_close', 'quantity_change', 'process_change', 'artwork_change', 'approval_cancel', 'step_edit', 'die_drawing_change', 'extra_plate', 'record_cancel', 'fg_write_off', 'customer_return', 'mr_cut', 'paper_alternative', 'supply_reassign']::text[]));
