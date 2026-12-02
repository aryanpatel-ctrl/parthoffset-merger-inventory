-- Every reference between tenant tables is a composite (tenant_id, id) foreign key (core.ts; schema audit 2026-11-23):
--   the id columns that had none (manufacturing, dispatch, purchasing, the issue slip's people: users, as the slip picks them)
--   the ones that pointed at the generic documents table now point at their own table (an issue's MR, a stock
--   movement's material document, a Job Sheet / Job Card row's and a process step's ArtWork)
--   the three single-column ones made tenant-safe (approval decisions, event handler runs, data move ids)
-- Checked on parthoffset_dev 2026-11-28: no row of any of them points at a missing parent.
ALTER TABLE "material_documents" ADD CONSTRAINT "material_documents_tenant_id" UNIQUE ("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_tenant_id" UNIQUE ("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_tenant_id" UNIQUE ("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "data_move_runs" ADD CONSTRAINT "data_move_runs_tenant_id" UNIQUE ("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "approval_decisions" DROP CONSTRAINT "approval_decisions_request_id_approval_requests_id_fk";
--> statement-breakpoint
ALTER TABLE "approval_decisions" ADD CONSTRAINT "approval_decisions_request_fk" FOREIGN KEY ("tenant_id", "request_id") REFERENCES "approval_requests"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "event_handler_runs" DROP CONSTRAINT "event_handler_runs_event_id_outbox_events_id_fk";
--> statement-breakpoint
ALTER TABLE "event_handler_runs" ADD CONSTRAINT "event_handler_runs_event_fk" FOREIGN KEY ("tenant_id", "event_id") REFERENCES "outbox_events"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "data_move_ids" DROP CONSTRAINT "data_move_ids_run_fk";
--> statement-breakpoint
ALTER TABLE "data_move_ids" ADD CONSTRAINT "data_move_ids_run_fk" FOREIGN KEY ("tenant_id", "run_id") REFERENCES "data_move_runs"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_doc_fk";
--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_doc_fk" FOREIGN KEY ("tenant_id", "material_doc_id") REFERENCES "material_documents"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "material_issues" DROP CONSTRAINT "material_issues_mr_fk";
--> statement-breakpoint
ALTER TABLE "material_issues" ADD CONSTRAINT "material_issues_mr_fk" FOREIGN KEY ("tenant_id", "mr_id") REFERENCES "material_requisitions"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "material_issues" ADD CONSTRAINT "material_issues_issued_to_fk" FOREIGN KEY ("tenant_id", "issued_to") REFERENCES "users"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "material_issues" ADD CONSTRAINT "material_issues_operator_fk" FOREIGN KEY ("tenant_id", "operator_id") REFERENCES "users"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "job_sheet_rows" DROP CONSTRAINT "job_sheet_rows_artwork_fk";
--> statement-breakpoint
ALTER TABLE "job_sheet_rows" ADD CONSTRAINT "job_sheet_rows_artwork_fk" FOREIGN KEY ("tenant_id", "artwork_id") REFERENCES "artworks"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "job_card_rows" DROP CONSTRAINT "job_card_rows_artwork_fk";
--> statement-breakpoint
ALTER TABLE "job_card_rows" ADD CONSTRAINT "job_card_rows_artwork_fk" FOREIGN KEY ("tenant_id", "artwork_id") REFERENCES "artworks"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "process_steps" DROP CONSTRAINT "process_steps_artwork_fk";
--> statement-breakpoint
ALTER TABLE "process_steps" ADD CONSTRAINT "process_steps_artwork_fk" FOREIGN KEY ("tenant_id", "artwork_id") REFERENCES "artworks"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "fg_moves" ADD CONSTRAINT "fg_moves_item_fk" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "fg_moves" ADD CONSTRAINT "fg_moves_location_fk" FOREIGN KEY ("tenant_id", "storage_location_id") REFERENCES "storage_locations"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "fg_moves" ADD CONSTRAINT "fg_moves_order_fk" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "orders_received"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "fg_moves" ADD CONSTRAINT "fg_moves_to_order_fk" FOREIGN KEY ("tenant_id", "to_order_id") REFERENCES "orders_received"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "fg_moves" ADD CONSTRAINT "fg_moves_material_doc_fk" FOREIGN KEY ("tenant_id", "material_doc_id") REFERENCES "material_documents"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "production_receipt_lines" ADD CONSTRAINT "production_receipt_lines_sob_fk" FOREIGN KEY ("tenant_id", "sob_id") REFERENCES "sales_order_bookings"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "production_receipt_lines" ADD CONSTRAINT "production_receipt_lines_order_fk" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "orders_received"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "production_receipt_lines" ADD CONSTRAINT "production_receipt_lines_item_fk" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "operation_card_row_materials" ADD CONSTRAINT "operation_card_row_materials_mr_fk" FOREIGN KEY ("tenant_id", "mr_id") REFERENCES "material_requisitions"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "operation_card_row_materials" ADD CONSTRAINT "operation_card_row_materials_mr_line_fk" FOREIGN KEY ("tenant_id", "mr_line_id") REFERENCES "mr_lines"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "operation_card_row_materials" ADD CONSTRAINT "operation_card_row_materials_item_fk" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "operation_card_rows" ADD CONSTRAINT "operation_card_rows_not_accounted_reason_fk" FOREIGN KEY ("tenant_id", "not_accounted_reason_id") REFERENCES "reasons"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "operation_card_rows" ADD CONSTRAINT "operation_card_rows_over_waste_reason_fk" FOREIGN KEY ("tenant_id", "over_waste_reason_id") REFERENCES "reasons"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "fg_quality_check_lines" ADD CONSTRAINT "fg_quality_check_lines_order_fk" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "orders_received"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "fg_quality_check_lines" ADD CONSTRAINT "fg_quality_check_lines_item_fk" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "fg_quality_check_lines" ADD CONSTRAINT "fg_quality_check_lines_check_list_fk" FOREIGN KEY ("tenant_id", "check_list_id") REFERENCES "qc_check_lists"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "process_quality_checks" ADD CONSTRAINT "process_quality_checks_check_list_fk" FOREIGN KEY ("tenant_id", "check_list_id") REFERENCES "qc_check_lists"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "process_quality_checks" ADD CONSTRAINT "process_quality_checks_inspector_fk" FOREIGN KEY ("tenant_id", "inspector_id") REFERENCES "users"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "job_work_challan_lines" ADD CONSTRAINT "job_work_challan_lines_mr_line_fk" FOREIGN KEY ("tenant_id", "mr_line_id") REFERENCES "mr_lines"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "job_work_challan_lines" ADD CONSTRAINT "job_work_challan_lines_location_fk" FOREIGN KEY ("tenant_id", "store_location_id") REFERENCES "storage_locations"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "customer_return_lines" ADD CONSTRAINT "customer_return_lines_dispatch_line_fk" FOREIGN KEY ("tenant_id", "dispatch_line_id") REFERENCES "dispatch_lines"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "customer_return_lines" ADD CONSTRAINT "customer_return_lines_order_fk" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "orders_received"("tenant_id", "id");
--> statement-breakpoint
-- Checked at commit, as dispatch_lines_batch_fk: an order edit that drops a batch is refused by its own hook first
ALTER TABLE "customer_return_lines" ADD CONSTRAINT "customer_return_lines_batch_fk" FOREIGN KEY ("tenant_id", "batch_id") REFERENCES "order_batches"("tenant_id", "id") DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "po_lines" ADD CONSTRAINT "po_lines_rfq_line_fk" FOREIGN KEY ("tenant_id", "rfq_line_id") REFERENCES "rfq_lines"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_review_fk" FOREIGN KEY ("tenant_id", "review_id") REFERENCES "quotation_reviews"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_rfq_fk" FOREIGN KEY ("tenant_id", "rfq_id") REFERENCES "rfqs"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "review_awards" ADD CONSTRAINT "review_awards_rfq_line_fk" FOREIGN KEY ("tenant_id", "rfq_line_id") REFERENCES "rfq_lines"("tenant_id", "id");
--> statement-breakpoint
ALTER TABLE "review_awards" ADD CONSTRAINT "review_awards_supplier_fk" FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "suppliers"("tenant_id", "id");
