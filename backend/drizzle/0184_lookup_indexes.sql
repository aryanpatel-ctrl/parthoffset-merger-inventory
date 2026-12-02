-- Indexes the reads already need (schema audit 2026-11-23):
--   a job's or an order's own stock read by its owner alone: the job's WIP and cost, FG stock, dispatch
--   (job-cost.service, production-job.service, manufacturing-reports.service, fg-stock.service, dispatch.service)
--   child columns read or cascaded by their parent with no index leading on them
--   an artwork number compared in lower case (OrdersService.assertArtworkNumberFree) and a Customer PO's orders
--   what is on its way to a location and a transfer line's item (FloorTopUpService.shortages / floorFigures)
CREATE INDEX IF NOT EXISTS "stock_movements_special" ON "stock_movements" USING btree ("tenant_id", "special_stock", "special_ref", "movement_type") WHERE "special_stock" <> '';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_balances_special" ON "stock_balances" USING btree ("tenant_id", "special_stock", "special_ref") WHERE "special_stock" <> '';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "production_receipt_operations_receipt" ON "production_receipt_operations" USING btree ("tenant_id", "receipt_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "artwork_decisions_artwork" ON "artwork_decisions" USING btree ("tenant_id", "artwork_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "artwork_tokens_artwork" ON "artwork_tokens" USING btree ("tenant_id", "artwork_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "process_step_tokens_step" ON "process_step_tokens" USING btree ("tenant_id", "step_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "process_steps_artwork" ON "process_steps" USING btree ("tenant_id", "artwork_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fg_quality_checks_card" ON "fg_quality_checks" USING btree ("tenant_id", "card_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_issue_lines_mr_line" ON "material_issue_lines" USING btree ("tenant_id", "mr_line_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mr_lines_alternative" ON "mr_lines" USING btree ("tenant_id", "alternative_of");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "orders_received_artwork_lower" ON "orders_received" USING btree ("tenant_id", lower("artwork_number"));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "orders_received_customer_po_id" ON "orders_received" USING btree ("tenant_id", "customer_po_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_transfers_to_location_idx" ON "stock_transfers" USING btree ("tenant_id", "to_location_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_transfer_lines_item_idx" ON "stock_transfer_lines" USING btree ("tenant_id", "item_id");
