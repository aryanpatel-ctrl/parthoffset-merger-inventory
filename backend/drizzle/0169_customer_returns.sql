-- Owner 2026-11-22 (the ERPNext check of dispatch: a Delivery Note's return, its batch, its cancel on the screens):
--   customer_returns / customer_return_lines  a customer's pieces back against a dispatch, with a reason (Reasons kind
--                                             customer_return), into quarantine as their order's blocked stock
--   dispatch_lines.fg_batch                   the finished goods batch chosen to go (none: the oldest first)
--   fg_moves kind release                     finished goods in quarantine (a return found fine) back to usable
ALTER TABLE "reasons" DROP CONSTRAINT "reasons_kind";--> statement-breakpoint
ALTER TABLE "reasons" ADD CONSTRAINT "reasons_kind" CHECK ("kind" = any(array['waste', 'downtime', 'qc_reject', 'close_short', 'reprint', 'grn_reject', 'rate_change', 'gsm_change', 'stock_adjustment', 'grn_variance', 'mr_purpose', 'mr_supplementary', 'order_close', 'quantity_change', 'process_change', 'artwork_change', 'approval_cancel', 'step_edit', 'die_drawing_change', 'extra_plate', 'record_cancel', 'fg_write_off', 'customer_return']::text[]));--> statement-breakpoint
ALTER TABLE "dispatch_lines" ADD COLUMN "fg_batch" text;--> statement-breakpoint
ALTER TABLE "fg_moves" DROP CONSTRAINT "fg_moves_kind";--> statement-breakpoint
ALTER TABLE "fg_moves" ADD CONSTRAINT "fg_moves_kind" CHECK ("fg_moves"."kind" in ('write_off', 'to_order', 'release') and "fg_moves"."quantity" > 0 and ("fg_moves"."kind" = 'to_order') = ("fg_moves"."to_order_id" is not null));--> statement-breakpoint
CREATE TABLE "customer_returns" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"dispatch_id" uuid NOT NULL,
	"return_date" date NOT NULL,
	"reason_code" text NOT NULL,
	"note" text,
	"material_doc_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customer_returns_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "customer_return_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"return_id" uuid NOT NULL,
	"dispatch_line_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"batch_id" uuid,
	"quantity" integer NOT NULL,
	CONSTRAINT "customer_return_lines_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "customer_return_lines_quantity" CHECK ("customer_return_lines"."quantity" > 0)
);
--> statement-breakpoint
ALTER TABLE "customer_returns" ADD CONSTRAINT "customer_returns_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_returns" ADD CONSTRAINT "customer_returns_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_returns" ADD CONSTRAINT "customer_returns_dispatch_fk" FOREIGN KEY ("tenant_id","dispatch_id") REFERENCES "public"."dispatches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_return_lines" ADD CONSTRAINT "customer_return_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_return_lines" ADD CONSTRAINT "customer_return_lines_return_fk" FOREIGN KEY ("tenant_id","return_id") REFERENCES "public"."customer_returns"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "customer_returns_dispatch" ON "customer_returns" USING btree ("tenant_id","dispatch_id");--> statement-breakpoint
CREATE INDEX "customer_return_lines_return" ON "customer_return_lines" USING btree ("tenant_id","return_id");--> statement-breakpoint
CREATE INDEX "customer_return_lines_order" ON "customer_return_lines" USING btree ("tenant_id","order_id");--> statement-breakpoint
ALTER TABLE "customer_returns" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customer_returns" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "customer_returns" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "customer_return_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "customer_return_lines" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "customer_return_lines" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
-- The returns' right: every role that makes dispatches gets it now (taken off on the Roles screen where not wanted)
UPDATE "roles" SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest("permissions" || ARRAY['customerReturn_create']::text[]) AS p
), "updated_at" = now()
WHERE 'dispatch_create' = any("permissions") AND NOT ('customerReturn_create' = any("permissions"));
--> statement-breakpoint
-- An order closed short by hand, or reopened for dispatch (orderreceivedreport_close): every role that edits orders gets it now
UPDATE "roles" SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest("permissions" || ARRAY['orderreceivedreport_close']::text[]) AS p
), "updated_at" = now()
WHERE 'orderreceivedreport_update' = any("permissions") AND NOT ('orderreceivedreport_close' = any("permissions"));
