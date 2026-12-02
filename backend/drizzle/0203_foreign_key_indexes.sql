-- An index for every foreign key that had none it could use (ERPNext comparison 2026-12-01, item 5: 242 found then,
-- 295 on dev at 0198 counting every key): (tenant_id, the key's column), the key's own columns in its order, so a
-- join from the parent, a "where used" check before a master goes inactive, and a parent's delete find its rows
-- without reading the whole table. Listed from pg_constraint / pg_index on dev (a key is covered when an index that is
-- not partial starts with its columns, in any order); none repeats an index that already starts with the same columns.
-- Named <table>_<column>_fk_idx.
CREATE INDEX IF NOT EXISTS "approval_requests_doc_id_fk_idx" ON "approval_requests" USING btree ("tenant_id", "doc_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "approval_rules_company_id_fk_idx" ON "approval_rules" USING btree ("tenant_id", "company_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "approval_rules_plant_id_fk_idx" ON "approval_rules" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "artwork_decisions_decided_by_fk_idx" ON "artwork_decisions" USING btree ("tenant_id", "decided_by");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "artwork_decisions_token_id_fk_idx" ON "artwork_decisions" USING btree ("tenant_id", "token_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "artwork_decisions_version_id_fk_idx" ON "artwork_decisions" USING btree ("tenant_id", "version_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "artwork_reminders_artwork_id_fk_idx" ON "artwork_reminders" USING btree ("tenant_id", "artwork_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "artwork_reminders_version_id_fk_idx" ON "artwork_reminders" USING btree ("tenant_id", "version_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "artwork_tokens_replaced_by_id_fk_idx" ON "artwork_tokens" USING btree ("tenant_id", "replaced_by_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "artwork_versions_artwork_id_fk_idx" ON "artwork_versions" USING btree ("tenant_id", "artwork_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "artwork_versions_designer_id_fk_idx" ON "artwork_versions" USING btree ("tenant_id", "designer_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "artworks_designer_id_fk_idx" ON "artworks" USING btree ("tenant_id", "designer_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "artworks_plant_id_fk_idx" ON "artworks" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "batch_inspections_material_doc_id_fk_idx" ON "batch_inspections" USING btree ("tenant_id", "material_doc_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "category_paper_types_category_id_fk_idx" ON "category_paper_types" USING btree ("tenant_id", "category_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "category_paper_types_paper_type_id_fk_idx" ON "category_paper_types" USING btree ("tenant_id", "paper_type_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "customer_po_lines_paper_type_id_fk_idx" ON "customer_po_lines" USING btree ("tenant_id", "paper_type_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "customer_po_lines_po_id_fk_idx" ON "customer_po_lines" USING btree ("tenant_id", "po_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "customer_po_lines_product_id_fk_idx" ON "customer_po_lines" USING btree ("tenant_id", "product_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "customer_pos_order_mode_id_fk_idx" ON "customer_pos" USING btree ("tenant_id", "order_mode_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "customer_pos_plant_id_fk_idx" ON "customer_pos" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "customer_return_lines_batch_id_fk_idx" ON "customer_return_lines" USING btree ("tenant_id", "batch_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "customer_return_lines_dispatch_line_id_fk_idx" ON "customer_return_lines" USING btree ("tenant_id", "dispatch_line_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "customer_returns_reason_id_fk_idx" ON "customer_returns" USING btree ("tenant_id", "reason_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "data_move_ids_run_id_fk_idx" ON "data_move_ids" USING btree ("tenant_id", "run_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "debit_note_lines_item_id_fk_idx" ON "debit_note_lines" USING btree ("tenant_id", "item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "debit_note_lines_debit_note_id_fk_idx" ON "debit_note_lines" USING btree ("tenant_id", "debit_note_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "debit_note_lines_po_line_id_fk_idx" ON "debit_note_lines" USING btree ("tenant_id", "po_line_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "debit_note_lines_return_line_id_fk_idx" ON "debit_note_lines" USING btree ("tenant_id", "return_line_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "debit_notes_po_id_fk_idx" ON "debit_notes" USING btree ("tenant_id", "po_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "debit_notes_return_id_fk_idx" ON "debit_notes" USING btree ("tenant_id", "return_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "debit_notes_supplier_id_fk_idx" ON "debit_notes" USING btree ("tenant_id", "supplier_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "dispatch_lines_batch_id_fk_idx" ON "dispatch_lines" USING btree ("tenant_id", "batch_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "dispatch_lines_sob_id_fk_idx" ON "dispatch_lines" USING btree ("tenant_id", "sob_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "dispatches_company_id_fk_idx" ON "dispatches" USING btree ("tenant_id", "company_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "dispatches_plant_id_fk_idx" ON "dispatches" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "document_links_from_id_fk_idx" ON "document_links" USING btree ("tenant_id", "from_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "documents_company_id_fk_idx" ON "documents" USING btree ("tenant_id", "company_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "documents_created_by_fk_idx" ON "documents" USING btree ("tenant_id", "created_by");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "documents_plant_id_fk_idx" ON "documents" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "downtime_entries_operator_id_fk_idx" ON "downtime_entries" USING btree ("tenant_id", "operator_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "downtime_entries_reason_id_fk_idx" ON "downtime_entries" USING btree ("tenant_id", "reason_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "downtime_entries_shift_id_fk_idx" ON "downtime_entries" USING btree ("tenant_id", "shift_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "event_handler_runs_event_id_fk_idx" ON "event_handler_runs" USING btree ("tenant_id", "event_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fg_moves_item_id_fk_idx" ON "fg_moves" USING btree ("tenant_id", "item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fg_moves_storage_location_id_fk_idx" ON "fg_moves" USING btree ("tenant_id", "storage_location_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fg_moves_material_doc_id_fk_idx" ON "fg_moves" USING btree ("tenant_id", "material_doc_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fg_moves_order_id_fk_idx" ON "fg_moves" USING btree ("tenant_id", "order_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fg_moves_reason_id_fk_idx" ON "fg_moves" USING btree ("tenant_id", "reason_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fg_moves_to_order_id_fk_idx" ON "fg_moves" USING btree ("tenant_id", "to_order_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fg_quality_check_lines_check_list_id_fk_idx" ON "fg_quality_check_lines" USING btree ("tenant_id", "check_list_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fg_quality_check_lines_item_id_fk_idx" ON "fg_quality_check_lines" USING btree ("tenant_id", "item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fg_quality_check_lines_order_id_fk_idx" ON "fg_quality_check_lines" USING btree ("tenant_id", "order_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fg_quality_check_lines_reject_reason_id_fk_idx" ON "fg_quality_check_lines" USING btree ("tenant_id", "reject_reason_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fg_quality_checks_inspector_id_fk_idx" ON "fg_quality_checks" USING btree ("tenant_id", "inspector_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "floor_people_department_id_fk_idx" ON "floor_people" USING btree ("tenant_id", "department_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "floor_people_user_id_fk_idx" ON "floor_people" USING btree ("tenant_id", "user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "floor_person_work_centres_person_id_fk_idx" ON "floor_person_work_centres" USING btree ("tenant_id", "person_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gang_jobs_approved_by_fk_idx" ON "gang_jobs" USING btree ("tenant_id", "approved_by");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gang_jobs_plant_id_fk_idx" ON "gang_jobs" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gate_entries_grn_id_fk_idx" ON "gate_entries" USING btree ("tenant_id", "grn_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gate_entries_plant_id_fk_idx" ON "gate_entries" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gate_entries_supplier_id_fk_idx" ON "gate_entries" USING btree ("tenant_id", "supplier_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gate_entry_lines_gate_entry_id_fk_idx" ON "gate_entry_lines" USING btree ("tenant_id", "gate_entry_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gate_entry_lines_po_line_id_fk_idx" ON "gate_entry_lines" USING btree ("tenant_id", "po_line_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "grn_inspection_lines_grn_line_id_fk_idx" ON "grn_inspection_lines" USING btree ("tenant_id", "grn_line_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "grn_inspection_lines_inspection_id_fk_idx" ON "grn_inspection_lines" USING btree ("tenant_id", "inspection_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "grn_inspection_lines_rejection_reason_id_fk_idx" ON "grn_inspection_lines" USING btree ("tenant_id", "rejection_reason_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "grn_inspections_material_doc_id_fk_idx" ON "grn_inspections" USING btree ("tenant_id", "material_doc_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "grn_inspections_grn_id_fk_idx" ON "grn_inspections" USING btree ("tenant_id", "grn_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "grn_inspections_reject_location_id_fk_idx" ON "grn_inspections" USING btree ("tenant_id", "reject_location_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "grn_lines_grn_id_fk_idx" ON "grn_lines" USING btree ("tenant_id", "grn_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "grn_lines_item_id_fk_idx" ON "grn_lines" USING btree ("tenant_id", "item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "grns_storage_location_id_fk_idx" ON "grns" USING btree ("tenant_id", "storage_location_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "grns_plant_id_fk_idx" ON "grns" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "grns_posted_doc_id_fk_idx" ON "grns" USING btree ("tenant_id", "posted_doc_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "grns_receipt_doc_id_fk_idx" ON "grns" USING btree ("tenant_id", "receipt_doc_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "grns_reversal_doc_id_fk_idx" ON "grns" USING btree ("tenant_id", "reversal_doc_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "grns_supplier_id_fk_idx" ON "grns" USING btree ("tenant_id", "supplier_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ink_readings_read_by_fk_idx" ON "ink_readings" USING btree ("tenant_id", "read_by");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "item_uoms_item_id_fk_idx" ON "item_uoms" USING btree ("tenant_id", "item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "item_uoms_uom_fk_idx" ON "item_uoms" USING btree ("tenant_id", "uom");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "items_paper_type_id_fk_idx" ON "items" USING btree ("tenant_id", "paper_type_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "items_rate_uom_fk_idx" ON "items" USING btree ("tenant_id", "rate_uom");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "items_stock_uom_fk_idx" ON "items" USING btree ("tenant_id", "stock_uom");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_card_closures_closed_by_fk_idx" ON "job_card_closures" USING btree ("tenant_id", "closed_by");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_card_closures_reopened_by_fk_idx" ON "job_card_closures" USING btree ("tenant_id", "reopened_by");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_card_increases_order_id_fk_idx" ON "job_card_increases" USING btree ("tenant_id", "order_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_card_plan_steps_machine_id_fk_idx" ON "job_card_plan_steps" USING btree ("tenant_id", "machine_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_card_plan_steps_operator_id_fk_idx" ON "job_card_plan_steps" USING btree ("tenant_id", "operator_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_card_plan_steps_sob_id_fk_idx" ON "job_card_plan_steps" USING btree ("tenant_id", "sob_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_card_rows_artwork_id_fk_idx" ON "job_card_rows" USING btree ("tenant_id", "artwork_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_card_submissions_submitted_by_fk_idx" ON "job_card_submissions" USING btree ("tenant_id", "submitted_by");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_card_submissions_withdrawn_by_fk_idx" ON "job_card_submissions" USING btree ("tenant_id", "withdrawn_by");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_cards_machine_id_fk_idx" ON "job_cards" USING btree ("tenant_id", "machine_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_cards_paper_item_id_fk_idx" ON "job_cards" USING btree ("tenant_id", "paper_item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_cards_plant_id_fk_idx" ON "job_cards" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_material_demand_lines_row_id_fk_idx" ON "job_material_demand_lines" USING btree ("tenant_id", "row_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_material_demands_gang_job_id_fk_idx" ON "job_material_demands" USING btree ("tenant_id", "gang_job_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_material_demands_snapshot_id_fk_idx" ON "job_material_demands" USING btree ("tenant_id", "snapshot_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_product_stops_card_id_fk_idx" ON "job_product_stops" USING btree ("tenant_id", "card_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_reprints_reason_id_fk_idx" ON "job_reprints" USING btree ("tenant_id", "reason_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_sheet_batches_row_id_fk_idx" ON "job_sheet_batches" USING btree ("tenant_id", "row_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_sheet_pending_closures_closed_by_fk_idx" ON "job_sheet_pending_closures" USING btree ("tenant_id", "closed_by");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_sheet_pending_closures_plant_id_fk_idx" ON "job_sheet_pending_closures" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_sheet_pending_closures_sheet_id_fk_idx" ON "job_sheet_pending_closures" USING btree ("tenant_id", "sheet_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_sheet_rows_sheet_id_fk_idx" ON "job_sheet_rows" USING btree ("tenant_id", "sheet_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_sheet_rows_sob_id_fk_idx" ON "job_sheet_rows" USING btree ("tenant_id", "sob_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_sheets_back_ink_reading_id_fk_idx" ON "job_sheets" USING btree ("tenant_id", "back_ink_reading_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_sheets_front_ink_reading_id_fk_idx" ON "job_sheets" USING btree ("tenant_id", "front_ink_reading_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_sheets_machine_id_fk_idx" ON "job_sheets" USING btree ("tenant_id", "machine_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_sheets_paper_item_id_fk_idx" ON "job_sheets" USING btree ("tenant_id", "paper_item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_sheets_plant_id_fk_idx" ON "job_sheets" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_work_bills_challan_id_fk_idx" ON "job_work_bills" USING btree ("tenant_id", "challan_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_work_challan_lines_item_id_fk_idx" ON "job_work_challan_lines" USING btree ("tenant_id", "item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_work_challan_lines_store_location_id_fk_idx" ON "job_work_challan_lines" USING btree ("tenant_id", "store_location_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_work_challan_lines_mr_line_id_fk_idx" ON "job_work_challan_lines" USING btree ("tenant_id", "mr_line_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_work_challans_opc_id_fk_idx" ON "job_work_challans" USING btree ("tenant_id", "opc_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_work_inwards_row_id_fk_idx" ON "job_work_inwards" USING btree ("tenant_id", "row_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "machines_department_id_fk_idx" ON "machines" USING btree ("tenant_id", "department_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "machines_supplier_id_fk_idx" ON "machines" USING btree ("tenant_id", "supplier_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_documents_company_id_fk_idx" ON "material_documents" USING btree ("tenant_id", "company_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_issue_lines_issue_id_fk_idx" ON "material_issue_lines" USING btree ("tenant_id", "issue_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_issue_lines_item_id_fk_idx" ON "material_issue_lines" USING btree ("tenant_id", "item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_issue_lines_storage_location_id_fk_idx" ON "material_issue_lines" USING btree ("tenant_id", "storage_location_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_issue_lots_material_doc_id_fk_idx" ON "material_issue_lots" USING btree ("tenant_id", "material_doc_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_issue_lots_storage_location_id_fk_idx" ON "material_issue_lots" USING btree ("tenant_id", "storage_location_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_issue_lots_wip_location_id_fk_idx" ON "material_issue_lots" USING btree ("tenant_id", "wip_location_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_issue_returns_material_doc_id_fk_idx" ON "material_issue_returns" USING btree ("tenant_id", "material_doc_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_issue_returns_issue_id_fk_idx" ON "material_issue_returns" USING btree ("tenant_id", "issue_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_issue_returns_line_id_fk_idx" ON "material_issue_returns" USING btree ("tenant_id", "line_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_issues_department_id_fk_idx" ON "material_issues" USING btree ("tenant_id", "department_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_issues_issued_to_fk_idx" ON "material_issues" USING btree ("tenant_id", "issued_to");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_issues_operator_id_fk_idx" ON "material_issues" USING btree ("tenant_id", "operator_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_issues_plant_id_fk_idx" ON "material_issues" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_issues_posted_doc_id_fk_idx" ON "material_issues" USING btree ("tenant_id", "posted_doc_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_issues_reversal_doc_id_fk_idx" ON "material_issues" USING btree ("tenant_id", "reversal_doc_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_planning_policies_company_id_fk_idx" ON "material_planning_policies" USING btree ("tenant_id", "company_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_planning_policies_plant_id_fk_idx" ON "material_planning_policies" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_planning_policies_preferred_supplier_id_fk_idx" ON "material_planning_policies" USING btree ("tenant_id", "preferred_supplier_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_requisitions_company_id_fk_idx" ON "material_requisitions" USING btree ("tenant_id", "company_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_requisitions_plant_id_fk_idx" ON "material_requisitions" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_requisitions_purpose_reason_id_fk_idx" ON "material_requisitions" USING btree ("tenant_id", "purpose_reason_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_storage_policies_issue_location_id_fk_idx" ON "material_storage_policies" USING btree ("tenant_id", "issue_location_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_storage_policies_plant_id_fk_idx" ON "material_storage_policies" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_storage_policies_receiving_location_id_fk_idx" ON "material_storage_policies" USING btree ("tenant_id", "receiving_location_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_storage_policies_replenish_from_location_id_fk_idx" ON "material_storage_policies" USING btree ("tenant_id", "replenish_from_location_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mr_line_lots_storage_location_id_fk_idx" ON "mr_line_lots" USING btree ("tenant_id", "storage_location_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mr_line_pegs_supply_line_id_fk_idx" ON "mr_line_pegs" USING btree ("tenant_id", "supply_line_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mr_lines_mr_id_fk_idx" ON "mr_lines" USING btree ("tenant_id", "mr_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mrp_proposals_item_id_fk_idx" ON "mrp_proposals" USING btree ("tenant_id", "item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mrp_proposals_plant_id_fk_idx" ON "mrp_proposals" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "notifications_doc_id_fk_idx" ON "notifications" USING btree ("tenant_id", "doc_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "number_range_counters_company_id_fk_idx" ON "number_range_counters" USING btree ("tenant_id", "company_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "number_ranges_company_id_fk_idx" ON "number_ranges" USING btree ("tenant_id", "company_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_card_row_materials_material_doc_id_fk_idx" ON "operation_card_row_materials" USING btree ("tenant_id", "material_doc_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_card_row_materials_item_id_fk_idx" ON "operation_card_row_materials" USING btree ("tenant_id", "item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_card_row_materials_mr_id_fk_idx" ON "operation_card_row_materials" USING btree ("tenant_id", "mr_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_card_row_materials_mr_line_id_fk_idx" ON "operation_card_row_materials" USING btree ("tenant_id", "mr_line_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_card_row_waste_reason_id_fk_idx" ON "operation_card_row_waste" USING btree ("tenant_id", "reason_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_card_rows_created_by_fk_idx" ON "operation_card_rows" USING btree ("tenant_id", "created_by");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_card_rows_machine_id_fk_idx" ON "operation_card_rows" USING btree ("tenant_id", "machine_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_card_rows_not_accounted_reason_id_fk_idx" ON "operation_card_rows" USING btree ("tenant_id", "not_accounted_reason_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_card_rows_over_waste_reason_id_fk_idx" ON "operation_card_rows" USING btree ("tenant_id", "over_waste_reason_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_card_rows_shift_id_fk_idx" ON "operation_card_rows" USING btree ("tenant_id", "shift_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_card_timers_machine_id_fk_idx" ON "operation_card_timers" USING btree ("tenant_id", "machine_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_card_timers_operator_id_fk_idx" ON "operation_card_timers" USING btree ("tenant_id", "operator_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_card_timers_row_id_fk_idx" ON "operation_card_timers" USING btree ("tenant_id", "row_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_cards_corrects_id_fk_idx" ON "operation_cards" USING btree ("tenant_id", "corrects_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_cards_planned_operator_id_fk_idx" ON "operation_cards" USING btree ("tenant_id", "planned_operator_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_cards_plant_id_fk_idx" ON "operation_cards" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_cards_sob_id_fk_idx" ON "operation_cards" USING btree ("tenant_id", "sob_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_cards_submission_id_fk_idx" ON "operation_cards" USING btree ("tenant_id", "submission_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_cards_supplier_id_fk_idx" ON "operation_cards" USING btree ("tenant_id", "supplier_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "operation_standards_plant_id_fk_idx" ON "operation_standards" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "order_batches_order_id_fk_idx" ON "order_batches" USING btree ("tenant_id", "order_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "orders_received_category_id_fk_idx" ON "orders_received" USING btree ("tenant_id", "category_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "orders_received_delivery_address_id_fk_idx" ON "orders_received" USING btree ("tenant_id", "delivery_address_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "orders_received_delivery_client_id_fk_idx" ON "orders_received" USING btree ("tenant_id", "delivery_client_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "orders_received_order_mode_id_fk_idx" ON "orders_received" USING btree ("tenant_id", "order_mode_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "orders_received_paper_type_id_fk_idx" ON "orders_received" USING btree ("tenant_id", "paper_type_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "orders_received_plant_id_fk_idx" ON "orders_received" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "orders_received_product_id_fk_idx" ON "orders_received" USING btree ("tenant_id", "product_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outbound_messages_company_id_fk_idx" ON "outbound_messages" USING btree ("tenant_id", "company_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "plants_company_id_fk_idx" ON "plants" USING btree ("tenant_id", "company_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "po_lines_item_id_fk_idx" ON "po_lines" USING btree ("tenant_id", "item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "po_lines_po_id_fk_idx" ON "po_lines" USING btree ("tenant_id", "po_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "po_lines_rfq_line_id_fk_idx" ON "po_lines" USING btree ("tenant_id", "rfq_line_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "process_quality_checks_card_id_fk_idx" ON "process_quality_checks" USING btree ("tenant_id", "card_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "process_quality_checks_check_list_id_fk_idx" ON "process_quality_checks" USING btree ("tenant_id", "check_list_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "process_quality_checks_inspector_id_fk_idx" ON "process_quality_checks" USING btree ("tenant_id", "inspector_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "process_step_responses_step_id_fk_idx" ON "process_step_responses" USING btree ("tenant_id", "step_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "process_step_responses_token_id_fk_idx" ON "process_step_responses" USING btree ("tenant_id", "token_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "process_step_reviews_decided_by_fk_idx" ON "process_step_reviews" USING btree ("tenant_id", "decided_by");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "process_step_reviews_round_id_fk_idx" ON "process_step_reviews" USING btree ("tenant_id", "round_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "process_step_reviews_step_id_fk_idx" ON "process_step_reviews" USING btree ("tenant_id", "step_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "process_step_rounds_step_id_fk_idx" ON "process_step_rounds" USING btree ("tenant_id", "step_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "process_step_rounds_supplier_id_fk_idx" ON "process_step_rounds" USING btree ("tenant_id", "supplier_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "process_steps_designer_id_fk_idx" ON "process_steps" USING btree ("tenant_id", "designer_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "process_steps_machine_id_fk_idx" ON "process_steps" USING btree ("tenant_id", "machine_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "process_steps_order_id_fk_idx" ON "process_steps" USING btree ("tenant_id", "order_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "process_steps_plant_id_fk_idx" ON "process_steps" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "process_steps_sob_id_fk_idx" ON "process_steps" USING btree ("tenant_id", "sob_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "process_steps_supplier_id_fk_idx" ON "process_steps" USING btree ("tenant_id", "supplier_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "production_receipt_lines_item_id_fk_idx" ON "production_receipt_lines" USING btree ("tenant_id", "item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "production_receipt_lines_sob_id_fk_idx" ON "production_receipt_lines" USING btree ("tenant_id", "sob_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "production_receipts_plant_id_fk_idx" ON "production_receipts" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "production_receipts_rework_card_id_fk_idx" ON "production_receipts" USING btree ("tenant_id", "rework_card_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "products_box_style_id_fk_idx" ON "products" USING btree ("tenant_id", "box_style_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "purchase_orders_plant_id_fk_idx" ON "purchase_orders" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "purchase_orders_source_quote_id_fk_idx" ON "purchase_orders" USING btree ("tenant_id", "source_quote_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "purchase_return_lines_blocked_location_id_fk_idx" ON "purchase_return_lines" USING btree ("tenant_id", "blocked_location_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "purchase_return_lines_grn_line_id_fk_idx" ON "purchase_return_lines" USING btree ("tenant_id", "grn_line_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "purchase_return_lines_item_id_fk_idx" ON "purchase_return_lines" USING btree ("tenant_id", "item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "purchase_return_lines_keep_location_id_fk_idx" ON "purchase_return_lines" USING btree ("tenant_id", "keep_location_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "purchase_return_lines_rejection_reason_id_fk_idx" ON "purchase_return_lines" USING btree ("tenant_id", "rejection_reason_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "purchase_return_lines_return_id_fk_idx" ON "purchase_return_lines" USING btree ("tenant_id", "return_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "purchase_returns_debit_note_id_fk_idx" ON "purchase_returns" USING btree ("tenant_id", "debit_note_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "purchase_returns_dispatch_doc_id_fk_idx" ON "purchase_returns" USING btree ("tenant_id", "dispatch_doc_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "purchase_returns_grn_id_fk_idx" ON "purchase_returns" USING btree ("tenant_id", "grn_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "purchase_returns_plant_id_fk_idx" ON "purchase_returns" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "purchase_returns_supplier_id_fk_idx" ON "purchase_returns" USING btree ("tenant_id", "supplier_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quotation_review_versions_review_id_fk_idx" ON "quotation_review_versions" USING btree ("tenant_id", "review_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quote_extension_requests_quote_doc_id_fk_idx" ON "quote_extension_requests" USING btree ("tenant_id", "quote_doc_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quote_extension_requests_link_id_fk_idx" ON "quote_extension_requests" USING btree ("tenant_id", "link_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quote_extension_requests_supplier_id_fk_idx" ON "quote_extension_requests" USING btree ("tenant_id", "supplier_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quote_lines_quote_id_fk_idx" ON "quote_lines" USING btree ("tenant_id", "quote_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quote_lines_rfq_line_id_fk_idx" ON "quote_lines" USING btree ("tenant_id", "rfq_line_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quotes_doc_id_fk_idx" ON "quotes" USING btree ("tenant_id", "doc_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quotes_link_id_fk_idx" ON "quotes" USING btree ("tenant_id", "link_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quotes_rfq_id_fk_idx" ON "quotes" USING btree ("tenant_id", "rfq_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "quotes_supplier_id_fk_idx" ON "quotes" USING btree ("tenant_id", "supplier_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "review_awards_quote_id_fk_idx" ON "review_awards" USING btree ("tenant_id", "quote_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "review_awards_review_id_fk_idx" ON "review_awards" USING btree ("tenant_id", "review_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "review_awards_rfq_line_id_fk_idx" ON "review_awards" USING btree ("tenant_id", "rfq_line_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "review_awards_supplier_id_fk_idx" ON "review_awards" USING btree ("tenant_id", "supplier_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rfq_lines_item_id_fk_idx" ON "rfq_lines" USING btree ("tenant_id", "item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rfq_lines_rfq_id_fk_idx" ON "rfq_lines" USING btree ("tenant_id", "rfq_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rfq_supplier_links_replaced_by_id_fk_idx" ON "rfq_supplier_links" USING btree ("tenant_id", "replaced_by_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rfq_supplier_links_rfq_id_fk_idx" ON "rfq_supplier_links" USING btree ("tenant_id", "rfq_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rfq_supplier_links_supplier_id_fk_idx" ON "rfq_supplier_links" USING btree ("tenant_id", "supplier_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rfq_suppliers_rfq_id_fk_idx" ON "rfq_suppliers" USING btree ("tenant_id", "rfq_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rfq_suppliers_supplier_id_fk_idx" ON "rfq_suppliers" USING btree ("tenant_id", "supplier_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rfqs_plant_id_fk_idx" ON "rfqs" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "routing_steps_routing_id_fk_idx" ON "routing_steps" USING btree ("tenant_id", "routing_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "routing_steps_work_centre_id_fk_idx" ON "routing_steps" USING btree ("tenant_id", "work_centre_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "routings_category_id_fk_idx" ON "routings" USING btree ("tenant_id", "category_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "routings_plant_id_fk_idx" ON "routings" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "routings_product_id_fk_idx" ON "routings" USING btree ("tenant_id", "product_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sales_order_bookings_binding_id_fk_idx" ON "sales_order_bookings" USING btree ("tenant_id", "binding_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sales_order_bookings_box_style_id_fk_idx" ON "sales_order_bookings" USING btree ("tenant_id", "box_style_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sales_order_bookings_label_type_id_fk_idx" ON "sales_order_bookings" USING btree ("tenant_id", "label_type_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sales_order_bookings_pesting_id_fk_idx" ON "sales_order_bookings" USING btree ("tenant_id", "pesting_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sales_order_bookings_plant_id_fk_idx" ON "sales_order_bookings" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "scrap_sale_lines_item_id_fk_idx" ON "scrap_sale_lines" USING btree ("tenant_id", "item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "settings_company_id_fk_idx" ON "settings" USING btree ("tenant_id", "company_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "settings_plant_id_fk_idx" ON "settings" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shifts_plant_id_fk_idx" ON "shifts" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shipping_labels_company_id_fk_idx" ON "shipping_labels" USING btree ("tenant_id", "company_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shipping_labels_dispatch_line_id_fk_idx" ON "shipping_labels" USING btree ("tenant_id", "dispatch_line_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shipping_labels_plant_id_fk_idx" ON "shipping_labels" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_adjustment_lines_adjustment_id_fk_idx" ON "stock_adjustment_lines" USING btree ("tenant_id", "adjustment_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_adjustment_lines_count_line_id_fk_idx" ON "stock_adjustment_lines" USING btree ("tenant_id", "count_line_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_adjustment_lines_item_id_fk_idx" ON "stock_adjustment_lines" USING btree ("tenant_id", "item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_adjustments_plant_id_fk_idx" ON "stock_adjustments" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_adjustments_posting_doc_id_fk_idx" ON "stock_adjustments" USING btree ("tenant_id", "posting_doc_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_adjustments_reason_id_fk_idx" ON "stock_adjustments" USING btree ("tenant_id", "reason_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_adjustments_reversal_doc_id_fk_idx" ON "stock_adjustments" USING btree ("tenant_id", "reversal_doc_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_batches_item_id_fk_idx" ON "stock_batches" USING btree ("tenant_id", "item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_count_lines_count_id_fk_idx" ON "stock_count_lines" USING btree ("tenant_id", "count_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_count_lines_item_id_fk_idx" ON "stock_count_lines" USING btree ("tenant_id", "item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_counts_adjustment_id_fk_idx" ON "stock_counts" USING btree ("tenant_id", "adjustment_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_counts_plant_id_fk_idx" ON "stock_counts" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_movements_plant_id_fk_idx" ON "stock_movements" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_transfer_lines_storage_location_id_fk_idx" ON "stock_transfer_lines" USING btree ("tenant_id", "storage_location_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_transfer_lines_transfer_id_fk_idx" ON "stock_transfer_lines" USING btree ("tenant_id", "transfer_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_transfers_from_location_id_fk_idx" ON "stock_transfers" USING btree ("tenant_id", "from_location_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_transfers_plant_id_fk_idx" ON "stock_transfers" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_transfers_posted_doc_id_fk_idx" ON "stock_transfers" USING btree ("tenant_id", "posted_doc_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_transfers_reversal_doc_id_fk_idx" ON "stock_transfers" USING btree ("tenant_id", "reversal_doc_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "storage_locations_supplier_id_fk_idx" ON "storage_locations" USING btree ("tenant_id", "supplier_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stored_files_company_id_fk_idx" ON "stored_files" USING btree ("tenant_id", "company_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stored_files_uploaded_by_fk_idx" ON "stored_files" USING btree ("tenant_id", "uploaded_by");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "supplier_material_terms_company_id_fk_idx" ON "supplier_material_terms" USING btree ("tenant_id", "company_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "supplier_material_terms_supplier_id_fk_idx" ON "supplier_material_terms" USING btree ("tenant_id", "supplier_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "supply_moves_reason_id_fk_idx" ON "supply_moves" USING btree ("tenant_id", "reason_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tools_client_id_fk_idx" ON "tools" USING btree ("tenant_id", "client_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tools_product_id_fk_idx" ON "tools" USING btree ("tenant_id", "product_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tools_supplier_id_fk_idx" ON "tools" USING btree ("tenant_id", "supplier_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "unit_conversions_to_code_fk_idx" ON "unit_conversions" USING btree ("tenant_id", "to_code");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_roles_company_id_fk_idx" ON "user_roles" USING btree ("tenant_id", "company_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_roles_plant_id_fk_idx" ON "user_roles" USING btree ("tenant_id", "plant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_roles_role_id_fk_idx" ON "user_roles" USING btree ("tenant_id", "role_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "users_department_id_fk_idx" ON "users" USING btree ("tenant_id", "department_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "users_designation_id_fk_idx" ON "users" USING btree ("tenant_id", "designation_id");
--> statement-breakpoint
-- documents' status key (0201): a status removed from meta.doc_type_statuses finds its documents by this
CREATE INDEX IF NOT EXISTS "documents_doc_type_status_fk_idx" ON "documents" USING btree ("doc_type", "status");
