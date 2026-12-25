-- Owner 2026-12-24 ("remove that and build from the scratch"). Process Approval (PS: printing plate, coating plate, die
-- drawing, foils, emboss, as the old team's) is KEPT (owner 2026-12-24: step 2 of the rebuild starts from it); the dev
-- database, migrated before that change, had its PS records put back from the backup. Everything after the Job Sheet is removed, to be built
-- again one step at a time (backend/docs/manufacturing-plan-2026-12-24.md). A full copy of the database is taken before
-- this runs (dev: deploy/backups/before-manufacturing-rebuild-2026-12-24/parthoffset_dev.dump; live: a dump on the server
-- before migrating). Order, SOB, ArtWork, Job Sheet, MR, buying, stock, dispatch and the masters (QC check lists,
-- tools, machines) stay. The stock ledger keeps every movement (a ledger line is never deleted): only the documents and
-- their tables go.
--   1. the Job Card (JC), Job Material Demand (JMD) and the 14 manufacturing document
--      types, with what points at them: approvals, links, history, events, comments, notifications, reminders, shared
--      links, messages; their statuses, number counters, number series and approval rules
--   2. a job MR keeps its type with no job document (MR ⇢ Job Card links)
--   3. their 58 tables (Job Card, JMD, material calculation, MRP, manufacturing) and the trigger function
--      of one of them
--   4. the settings only the removed code read; the rights only its screens checked
CREATE TEMP TABLE "removed_docs" ON COMMIT DROP AS SELECT "id" FROM "documents"
  WHERE "doc_type" IN ('JC', 'JMD', 'OPC', 'PRD', 'DTE', 'JWC', 'SCO', 'SCR', 'RJN', 'LCL', 'SCS', 'FGM', 'FQC', 'PQC', 'IPQC', 'WTR');
--> statement-breakpoint
UPDATE "material_requisitions" SET "job_doc_id" = NULL WHERE "job_doc_id" IN (SELECT "id" FROM "removed_docs");
--> statement-breakpoint
DELETE FROM "approval_decisions" WHERE "request_id" IN (SELECT "id" FROM "approval_requests" WHERE "doc_id" IN (SELECT "id" FROM "removed_docs"));
--> statement-breakpoint
DELETE FROM "approval_requests" WHERE "doc_id" IN (SELECT "id" FROM "removed_docs");
--> statement-breakpoint
DELETE FROM "document_links" WHERE "from_id" IN (SELECT "id" FROM "removed_docs") OR "to_id" IN (SELECT "id" FROM "removed_docs");
--> statement-breakpoint
DELETE FROM "change_log" WHERE "doc_id" IN (SELECT "id" FROM "removed_docs");
--> statement-breakpoint
DELETE FROM "event_handler_runs" WHERE "event_id" IN (SELECT "id" FROM "outbox_events" WHERE "doc_id" IN (SELECT "id" FROM "removed_docs"));
--> statement-breakpoint
DELETE FROM "outbox_events" WHERE "doc_id" IN (SELECT "id" FROM "removed_docs");
--> statement-breakpoint
DELETE FROM "notifications" WHERE "doc_id" IN (SELECT "id" FROM "removed_docs");
--> statement-breakpoint
DELETE FROM "doc_comments" WHERE "doc_id" IN (SELECT "id" FROM "removed_docs");
--> statement-breakpoint
DELETE FROM "scheduled_reminders" WHERE "doc_id" IN (SELECT "id" FROM "removed_docs");
--> statement-breakpoint
DELETE FROM "shared_document_links" WHERE "doc_id" IN (SELECT "id" FROM "removed_docs");
--> statement-breakpoint
DELETE FROM "outbound_messages" WHERE "doc_id" IN (SELECT "id" FROM "removed_docs");
--> statement-breakpoint
DROP TABLE IF EXISTS
  "job_cards", "job_card_rows", "job_card_row_batches", "job_card_materials", "job_card_increases", "job_card_plan_steps",
  "material_calculation_snapshots", "job_material_demands", "job_material_demand_lines",
  "mrp_runs", "mrp_proposals",
  "job_card_submissions", "operation_cards", "operation_card_sub_operations", "operation_card_scheduled_times",
  "operation_card_rows", "operation_card_row_waste", "operation_card_row_materials", "operation_card_timers",
  "production_receipts", "production_receipt_lines", "production_receipt_drafts", "production_receipt_operations",
  "fg_quality_checks", "fg_quality_check_lines", "job_card_closures", "downtime_entries", "job_reprints", "job_product_stops",
  "machine_working_hours", "job_work_challans", "job_work_challan_lines", "job_work_inwards", "job_work_bills",
  "subcontracting_orders", "subcontracting_receipts", "subcontracting_receipt_items", "scrap_sales", "scrap_sale_lines",
  "fg_moves", "fg_packs", "job_hold_releases", "first_piece_checks", "process_qc_requests", "process_quality_checks",
  "wip_transfers", "rejection_notes", "loss_claims" CASCADE;
--> statement-breakpoint
DROP FUNCTION IF EXISTS "operation_card_takes_sub_operations"();
--> statement-breakpoint
DELETE FROM "documents" WHERE "id" IN (SELECT "id" FROM "removed_docs");
--> statement-breakpoint
DELETE FROM "meta"."doc_type_statuses" WHERE "doc_type" IN ('JC', 'JMD', 'OPC', 'PRD', 'DTE', 'JWC', 'SCO', 'SCR', 'RJN', 'LCL', 'SCS', 'FGM', 'FQC', 'PQC', 'IPQC', 'WTR');
--> statement-breakpoint
DELETE FROM "number_range_counters" WHERE "doc_type" IN ('JC', 'JMD', 'OPC', 'PRD', 'DTE', 'JWC', 'SCO', 'SCR', 'RJN', 'LCL', 'SCS', 'FGM', 'FQC', 'PQC', 'IPQC', 'WTR');
--> statement-breakpoint
DELETE FROM "number_ranges" WHERE "doc_type" IN ('JC', 'JMD', 'OPC', 'PRD', 'DTE', 'JWC', 'SCO', 'SCR', 'RJN', 'LCL', 'SCS', 'FGM', 'FQC', 'PQC', 'IPQC', 'WTR');
--> statement-breakpoint
DELETE FROM "approval_rules" WHERE "doc_type" IN ('JC', 'JMD', 'OPC', 'PRD', 'DTE', 'JWC', 'SCO', 'SCR', 'RJN', 'LCL', 'SCS', 'FGM', 'FQC', 'PQC', 'IPQC', 'WTR');
--> statement-breakpoint
DELETE FROM "settings" WHERE "key" LIKE 'manufacturing.%' OR "key" LIKE 'planning.%'
  OR "key" IN ('production.demand_review', 'production.demand_on_button', 'production.mr_consider_moq', 'production.mr_consider_projected_qty',
    'production.mr_include_safety_stock', 'production.mr_required_by', 'production.job_sheet_materials_complete', 'production.job_sheet_packing_complete');
--> statement-breakpoint
CREATE TEMP TABLE "removed_rights" ON COMMIT DROP AS SELECT unnest(array[
  'fgStock_adjust', 'fgQc_decide', 'processQc_decide', 'productionJob_close']::text[]) AS "p";
--> statement-breakpoint
UPDATE "roles" SET "permissions" = array(SELECT p FROM unnest("permissions") p WHERE p NOT IN (SELECT "p" FROM "removed_rights")), "updated_at" = now()
  WHERE "permissions" && array(SELECT "p" FROM "removed_rights");
--> statement-breakpoint
UPDATE "users" SET "extra_permissions" = array(SELECT p FROM unnest("extra_permissions") p WHERE p NOT IN (SELECT "p" FROM "removed_rights"))
  WHERE "extra_permissions" && array(SELECT "p" FROM "removed_rights");
--> statement-breakpoint
UPDATE "users" SET "revoked_permissions" = array(SELECT p FROM unnest("revoked_permissions") p WHERE p NOT IN (SELECT "p" FROM "removed_rights"))
  WHERE "revoked_permissions" && array(SELECT "p" FROM "removed_rights");
