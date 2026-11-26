-- Owner 2026-11-22 (the ERPNext / SAP check of manufacturing to dispatch): an order's finished goods could not be written
-- off or moved, so rejected cartons stayed blocked for ever and overs could not go to a repeat order. fg_moves: a lot of
-- an order's finished goods written off (with a reason, Reasons kind fg_write_off) or moved to another order of the same
-- product; its own right fgStock_adjust (given on the Roles screen).
ALTER TABLE "reasons" DROP CONSTRAINT "reasons_kind";--> statement-breakpoint
ALTER TABLE "reasons" ADD CONSTRAINT "reasons_kind" CHECK ("kind" = any(array['waste', 'downtime', 'qc_reject', 'close_short', 'reprint', 'grn_reject', 'rate_change', 'gsm_change', 'stock_adjustment', 'grn_variance', 'mr_purpose', 'mr_supplementary', 'order_close', 'quantity_change', 'process_change', 'artwork_change', 'approval_cancel', 'step_edit', 'die_drawing_change', 'extra_plate', 'record_cancel', 'fg_write_off']::text[]));--> statement-breakpoint
CREATE TABLE "fg_moves" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"item_id" uuid NOT NULL,
	"storage_location_id" uuid NOT NULL,
	"batch" text NOT NULL,
	"stock_type" text NOT NULL,
	"order_id" uuid NOT NULL,
	"to_order_id" uuid,
	"quantity" numeric(14, 3) NOT NULL,
	"move_date" date NOT NULL,
	"reason_code" text,
	"note" text,
	"material_doc_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fg_moves_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "fg_moves_kind" CHECK ("fg_moves"."kind" in ('write_off', 'to_order') and "fg_moves"."quantity" > 0 and ("fg_moves"."kind" = 'to_order') = ("fg_moves"."to_order_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "fg_moves" ADD CONSTRAINT "fg_moves_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fg_moves" ADD CONSTRAINT "fg_moves_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fg_moves" ADD CONSTRAINT "fg_moves_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "fg_moves_plant" ON "fg_moves" USING btree ("tenant_id","plant_id","move_date");--> statement-breakpoint
ALTER TABLE "fg_moves" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "fg_moves" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "fg_moves" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
