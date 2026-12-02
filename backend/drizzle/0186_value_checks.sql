-- The values the code writes, checked by the database too (schema audit 2026-11-23), as their siblings already were:
--   stock types (part of the lot key: a typo would make a separate lot), the code-level lists of MR types, MR line
--   decisions, PO line, quote, RFQ supplier and approval statuses, adjustment types; a master's status is 1 or 0; an MR
--   line's quantities are never below 0. A dispatch takes an order without batches once (no batch counts as one value).
-- Checked on parthoffset_dev 2026-11-28: every row passes.
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_stock_type" CHECK ("stock_type" in ('unrestricted', 'quality', 'blocked'));
--> statement-breakpoint
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_stock_type" CHECK ("stock_type" in ('unrestricted', 'quality', 'blocked'));
--> statement-breakpoint
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_stock_type" CHECK ("stock_type" in ('unrestricted', 'quality', 'blocked'));
--> statement-breakpoint
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_stock_type" CHECK ("stock_type" in ('unrestricted', 'quality', 'blocked'));
--> statement-breakpoint
ALTER TABLE "stock_adjustment_lines" ADD CONSTRAINT "stock_adjustment_lines_stock_type" CHECK ("stock_type" in ('unrestricted', 'quality', 'blocked'));
--> statement-breakpoint
ALTER TABLE "fg_moves" ADD CONSTRAINT "fg_moves_stock_type" CHECK ("stock_type" in ('unrestricted', 'quality', 'blocked'));
--> statement-breakpoint
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_type" CHECK ("adjustment_type" in ('increase', 'decrease', 'write_off', 'correction', 'opening', 'audit'));
--> statement-breakpoint
ALTER TABLE "material_requisitions" ADD CONSTRAINT "material_requisitions_type" CHECK ("mr_type" in ('job', 'advance', 'supplementary', 'reorder'));
--> statement-breakpoint
ALTER TABLE "mr_lines" ADD CONSTRAINT "mr_lines_quantities" CHECK ("quantity" >= 0 and ("approved_qty" is null or "approved_qty" >= 0) and ("review_qty" is null or "review_qty" >= 0));
--> statement-breakpoint
ALTER TABLE "mr_lines" ADD CONSTRAINT "mr_lines_decision" CHECK ("decision" in ('pending', 'approved', 'held', 'rejected'));
--> statement-breakpoint
ALTER TABLE "po_lines" ADD CONSTRAINT "po_lines_status" CHECK ("status" in ('open', 'partially_received', 'received', 'closed_short', 'cancelled'));
--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_status" CHECK ("status" in ('current', 'superseded', 'removed'));
--> statement-breakpoint
ALTER TABLE "rfq_suppliers" ADD CONSTRAINT "rfq_suppliers_status" CHECK ("status" in ('invited', 'withdrawn') and "response" in ('pending', 'quoted', 'declined'));
--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_status" CHECK ("status" in ('pending', 'approved', 'rejected', 'withdrawn'));
--> statement-breakpoint
ALTER TABLE "departments" ADD CONSTRAINT "departments_status" CHECK ("status" in (0, 1));
--> statement-breakpoint
ALTER TABLE "designations" ADD CONSTRAINT "designations_status" CHECK ("status" in (0, 1));
--> statement-breakpoint
ALTER TABLE "storage_locations" ADD CONSTRAINT "storage_locations_status" CHECK ("status" in (0, 1));
--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_status" CHECK ("status" in (0, 1));
--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_status" CHECK ("status" in (0, 1));
--> statement-breakpoint
ALTER TABLE "order_modes" ADD CONSTRAINT "order_modes_status" CHECK ("status" in (0, 1));
--> statement-breakpoint
ALTER TABLE "paper_types" ADD CONSTRAINT "paper_types_status" CHECK ("status" in (0, 1));
--> statement-breakpoint
ALTER TABLE "process_options" ADD CONSTRAINT "process_options_status" CHECK ("status" in (0, 1));
--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_status" CHECK ("status" in (0, 1));
--> statement-breakpoint
ALTER TABLE "qc_check_lists" ADD CONSTRAINT "qc_check_lists_status" CHECK ("status" in (0, 1));
--> statement-breakpoint
ALTER TABLE "floor_people" ADD CONSTRAINT "floor_people_status" CHECK ("status" in (0, 1));
--> statement-breakpoint
ALTER TABLE "machines" ADD CONSTRAINT "machines_status" CHECK ("status" in (0, 1));
--> statement-breakpoint
ALTER TABLE "operation_standards" ADD CONSTRAINT "operation_standards_status" CHECK ("status" in (0, 1));
--> statement-breakpoint
ALTER TABLE "operation_types" ADD CONSTRAINT "operation_types_status" CHECK ("status" in (0, 1));
--> statement-breakpoint
ALTER TABLE "reasons" ADD CONSTRAINT "reasons_status" CHECK ("status" in (0, 1));
--> statement-breakpoint
ALTER TABLE "routings" ADD CONSTRAINT "routings_status" CHECK ("status" in (0, 1));
--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_status" CHECK ("status" in (0, 1));
--> statement-breakpoint
ALTER TABLE "tools" ADD CONSTRAINT "tools_status" CHECK ("status" in (0, 1));
--> statement-breakpoint
DROP INDEX "dispatch_lines_order_batch";
--> statement-breakpoint
CREATE UNIQUE INDEX "dispatch_lines_order_batch" ON "dispatch_lines" USING btree ("tenant_id", "dispatch_id", "order_id", coalesce("batch_id", '00000000-0000-0000-0000-000000000000'::uuid));
