-- Owner 2026-12-02: no gang jobs. A Job Sheet is for one product (the rule is the Job Sheet service's: a sheet made before
-- with several products keeps them); the Gang Job document (GJ), its approvals and the product Job Cards (PJC) a ganged
-- print run made are gone. A Job Card made before from a ganged sheet stays one Job Card with its product rows.
--   1. the job material demands' link to a Gang Job dropped
--   2. the Gang Jobs and product Job Cards with what points at them: approvals, document links, history, events
--   3. their tables, statuses, number counters and number series; the gangJob_approve right and GJ approval rules
UPDATE "job_material_demands" SET "gang_job_id" = NULL WHERE "gang_job_id" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE "job_material_demands" DROP COLUMN "gang_job_id";
--> statement-breakpoint
CREATE TEMP TABLE "gang_docs" ON COMMIT DROP AS SELECT "id" FROM "documents" WHERE "doc_type" IN ('GJ', 'PJC');
--> statement-breakpoint
DELETE FROM "approval_decisions" WHERE "request_id" IN (SELECT "id" FROM "approval_requests" WHERE "doc_id" IN (SELECT "id" FROM "gang_docs"));
--> statement-breakpoint
DELETE FROM "approval_requests" WHERE "doc_id" IN (SELECT "id" FROM "gang_docs");
--> statement-breakpoint
DELETE FROM "document_links" WHERE "from_id" IN (SELECT "id" FROM "gang_docs") OR "to_id" IN (SELECT "id" FROM "gang_docs");
--> statement-breakpoint
DELETE FROM "change_log" WHERE "doc_id" IN (SELECT "id" FROM "gang_docs");
--> statement-breakpoint
DELETE FROM "outbox_events" WHERE "doc_id" IN (SELECT "id" FROM "gang_docs");
--> statement-breakpoint
DROP TABLE "job_card_products";
--> statement-breakpoint
DROP TABLE "gang_jobs";
--> statement-breakpoint
DELETE FROM "documents" WHERE "id" IN (SELECT "id" FROM "gang_docs");
--> statement-breakpoint
DELETE FROM "meta"."doc_type_statuses" WHERE "doc_type" IN ('GJ', 'PJC');
--> statement-breakpoint
DELETE FROM "number_range_counters" WHERE "doc_type" IN ('GJ', 'PJC');
--> statement-breakpoint
DELETE FROM "number_ranges" WHERE "doc_type" IN ('GJ', 'PJC');
--> statement-breakpoint
DELETE FROM "approval_rules" WHERE "doc_type" = 'GJ';
--> statement-breakpoint
UPDATE "roles" SET "permissions" = array_remove("permissions", 'gangJob_approve'), "updated_at" = now() WHERE 'gangJob_approve' = any("permissions");
