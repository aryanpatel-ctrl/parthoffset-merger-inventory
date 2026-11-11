-- No BOM (owner 2026-11-11: "in our flow we do not need BOM; it adds complexity"). A job's materials come only from its
-- Job Sheet (paper), its imposed PDF (ink) and the approved material rules. Every BOM document goes, with all that points
-- at it (its approvals, change documents, links, notifications, files, reminders, events), its number range, its approval
-- rules and its rights; then the job's BOM columns and the BOM tables. Row-level security set aside for the clean-up (the
-- owner role)
ALTER TABLE "documents" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "approval_requests" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "approval_decisions" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "approval_rules" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "change_log" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "document_links" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "notifications" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "shared_document_links" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "scheduled_reminders" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "stored_files" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "outbound_messages" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "outbox_events" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "event_handler_runs" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "number_ranges" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "number_range_counters" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "users" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- What points at a BOM document
DELETE FROM "approval_decisions" WHERE "request_id" IN (SELECT r."id" FROM "approval_requests" r JOIN "documents" d ON d."id" = r."doc_id" WHERE d."doc_type" = 'BOM');--> statement-breakpoint
DELETE FROM "approval_requests" WHERE "doc_id" IN (SELECT "id" FROM "documents" WHERE "doc_type" = 'BOM');--> statement-breakpoint
DELETE FROM "document_links" WHERE "from_id" IN (SELECT "id" FROM "documents" WHERE "doc_type" = 'BOM') OR "to_id" IN (SELECT "id" FROM "documents" WHERE "doc_type" = 'BOM');--> statement-breakpoint
DELETE FROM "notifications" WHERE "doc_type" = 'BOM' OR "doc_id" IN (SELECT "id" FROM "documents" WHERE "doc_type" = 'BOM');--> statement-breakpoint
DELETE FROM "shared_document_links" WHERE "doc_type" = 'BOM' OR "doc_id" IN (SELECT "id" FROM "documents" WHERE "doc_type" = 'BOM');--> statement-breakpoint
DELETE FROM "scheduled_reminders" WHERE "doc_id" IN (SELECT "id" FROM "documents" WHERE "doc_type" = 'BOM');--> statement-breakpoint
DELETE FROM "stored_files" WHERE "owner_type" = 'document' AND "owner_id" IN (SELECT "id" FROM "documents" WHERE "doc_type" = 'BOM');--> statement-breakpoint
DELETE FROM "outbound_messages" WHERE "doc_type" = 'BOM';--> statement-breakpoint
DELETE FROM "event_handler_runs" WHERE "event_id" IN (SELECT "id" FROM "outbox_events" WHERE "doc_type" = 'BOM');--> statement-breakpoint
DELETE FROM "outbox_events" WHERE "doc_type" = 'BOM';--> statement-breakpoint
DELETE FROM "change_log" WHERE "doc_type" = 'BOM' OR "doc_id" IN (SELECT "id" FROM "documents" WHERE "doc_type" = 'BOM');--> statement-breakpoint
-- The job's BOM: its selection on the SOB, and the Job Sheet's and Job Card's columns
ALTER TABLE "job_bom_selections" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "job_bom_selections" CASCADE;--> statement-breakpoint
ALTER TABLE "job_sheet_rows" DROP CONSTRAINT "job_sheet_rows_bom_fk";--> statement-breakpoint
ALTER TABLE "job_sheet_rows" DROP COLUMN "bom_version_id";--> statement-breakpoint
ALTER TABLE "job_sheet_rows" DROP COLUMN "bom_reason";--> statement-breakpoint
ALTER TABLE "job_card_rows" DROP CONSTRAINT "job_card_rows_bom_fk";--> statement-breakpoint
ALTER TABLE "job_card_rows" DROP COLUMN "bom_version_id";--> statement-breakpoint
-- The BOM tables, what hangs off a version first, then the versions (each a document) and their headers
ALTER TABLE "bom_line_alternatives" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "bom_line_alternatives";--> statement-breakpoint
ALTER TABLE "bom_applicability_rules" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "bom_applicability_rules";--> statement-breakpoint
ALTER TABLE "bom_material_lines" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "bom_material_lines";--> statement-breakpoint
ALTER TABLE "bom_process_lines" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "bom_process_lines";--> statement-breakpoint
ALTER TABLE "bom_versions" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "bom_versions";--> statement-breakpoint
ALTER TABLE "bom_headers" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "bom_headers";--> statement-breakpoint
-- The BOM documents themselves, their number range and approval rules, and the BOM rights wherever they are held
DELETE FROM "documents" WHERE "doc_type" = 'BOM';--> statement-breakpoint
DELETE FROM "number_range_counters" WHERE "doc_type" = 'BOM';--> statement-breakpoint
DELETE FROM "number_ranges" WHERE "doc_type" = 'BOM';--> statement-breakpoint
DELETE FROM "approval_rules" WHERE "doc_type" = 'BOM';--> statement-breakpoint
UPDATE "roles" SET "permissions" = array(SELECT p FROM unnest("permissions") p WHERE p NOT IN ('bom_read', 'bom_create', 'bom_update', 'bom_review', 'bom_approve', 'bom_approve_own'))
  WHERE "permissions" && ARRAY['bom_read', 'bom_create', 'bom_update', 'bom_review', 'bom_approve', 'bom_approve_own'];--> statement-breakpoint
UPDATE "users" SET "extra_permissions" = array(SELECT p FROM unnest("extra_permissions") p WHERE p NOT IN ('bom_read', 'bom_create', 'bom_update', 'bom_review', 'bom_approve', 'bom_approve_own'))
  WHERE "extra_permissions" && ARRAY['bom_read', 'bom_create', 'bom_update', 'bom_review', 'bom_approve', 'bom_approve_own'];--> statement-breakpoint
UPDATE "users" SET "revoked_permissions" = array(SELECT p FROM unnest("revoked_permissions") p WHERE p NOT IN ('bom_read', 'bom_create', 'bom_update', 'bom_review', 'bom_approve', 'bom_approve_own'))
  WHERE "revoked_permissions" && ARRAY['bom_read', 'bom_create', 'bom_update', 'bom_review', 'bom_approve', 'bom_approve_own'];--> statement-breakpoint
ALTER TABLE "users" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "number_range_counters" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "number_ranges" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "event_handler_runs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "outbox_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "outbound_messages" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "stored_files" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "scheduled_reminders" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "shared_document_links" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "notifications" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "document_links" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "change_log" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "approval_rules" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "approval_decisions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "approval_requests" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;
