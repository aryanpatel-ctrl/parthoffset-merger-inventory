-- Allowed document statuses as data (ERPNext comparison 2026-12-01, item 4; ERPNext: a DocType's status options):
-- every status of every document lifecycle defined in code (src/core/documents/lifecycle.ts, each module's
-- defineLifecycle), and documents.status is a foreign key to it, so the database refuses a status no lifecycle has.
-- Kept in its own schema "meta": it is data the code defines, not a company's (no tenant), and is never emptied with
-- business data. The list below was generated from the compiled lifecycles (test/doc-type-statuses.test.ts checks
-- the table equals them: a status added in code needs a migration adding it here). Any pair already in documents is
-- added too, so data written before never fails.
CREATE SCHEMA IF NOT EXISTS "meta";
--> statement-breakpoint
GRANT USAGE ON SCHEMA "meta" TO PUBLIC;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meta"."doc_type_statuses" (
  "doc_type" text NOT NULL,
  "status" text NOT NULL,
  CONSTRAINT "doc_type_statuses_pkey" PRIMARY KEY ("doc_type", "status")
);
--> statement-breakpoint
-- Read by anyone (the app's role among them); written by migrations only
REVOKE ALL ON "meta"."doc_type_statuses" FROM PUBLIC;
--> statement-breakpoint
GRANT SELECT ON "meta"."doc_type_statuses" TO PUBLIC;
--> statement-breakpoint
INSERT INTO "meta"."doc_type_statuses" ("doc_type", "status") VALUES
  ('ADJ', 'approved'), ('ADJ', 'cancelled'), ('ADJ', 'draft'), ('ADJ', 'pending_approval'), ('ADJ', 'posted'), ('ADJ', 'rejected'),
  ('AUD', 'cancelled'), ('AUD', 'completed'), ('AUD', 'draft'), ('AUD', 'in_progress'), ('AUD', 'pending_review'),
  ('AW', 'approval_pending'), ('AW', 'approved'), ('AW', 'cancelled'), ('AW', 'correction_required'), ('AW', 'pending'), ('AW', 'rejected'),
  ('CPO', 'accepted'), ('CPO', 'cancelled'), ('CPO', 'received'),
  ('CRT', 'cancelled'), ('CRT', 'posted'),
  ('DN', 'cancelled'), ('DN', 'disputed'), ('DN', 'raised'), ('DN', 'settled'),
  ('DSP', 'cancelled'), ('DSP', 'dispatched'), ('DSP', 'draft'),
  ('DTE', 'cancelled'), ('DTE', 'ended'), ('DTE', 'running'),
  ('FGM', 'cancelled'), ('FGM', 'posted'),
  ('FQC', 'cancelled'), ('FQC', 'decided'),
  ('GATE', 'cancelled'), ('GATE', 'open'), ('GATE', 'received'), ('GATE', 'returned'),
  ('GJ', 'approved'), ('GJ', 'cancelled'), ('GJ', 'draft'), ('GJ', 'pending_approval'),
  ('GRN', 'cancelled'), ('GRN', 'draft'), ('GRN', 'qc_done'), ('GRN', 'qc_failed'), ('GRN', 'qc_passed'), ('GRN', 'sent_to_qc'),
  ('JC', 'cancelled'), ('JC', 'closed'), ('JC', 'completed'), ('JC', 'in_process'), ('JC', 'not_started'), ('JC', 'open'), ('JC', 'stopped'),
  ('JMD', 'approved'), ('JMD', 'cancelled'), ('JMD', 'closed'), ('JMD', 'draft'), ('JMD', 'fulfilled'), ('JMD', 'in_planning'), ('JMD', 'pending_approval'), ('JMD', 'sent_back'),
  ('JS', 'cancelled'), ('JS', 'complete'), ('JS', 'pending'),
  ('JWC', 'cancelled'), ('JWC', 'draft'), ('JWC', 'partly_received'), ('JWC', 'received'), ('JWC', 'sent'),
  ('MATDOC', 'posted'), ('MATDOC', 'reversed'),
  ('MI', 'cancelled'), ('MI', 'draft'), ('MI', 'issued'), ('MI', 'partially_returned'), ('MI', 'returned'),
  ('MR', 'approved'), ('MR', 'cancelled'), ('MR', 'closed'), ('MR', 'draft'), ('MR', 'fulfilled'), ('MR', 'pending_approval'), ('MR', 'rejected'), ('MR', 'under_review'),
  ('OPC', 'cancelled'), ('OPC', 'completed'), ('OPC', 'on_hold'), ('OPC', 'open'), ('OPC', 'work_in_progress'),
  ('OR', 'cancelled'), ('OR', 'closed'), ('OR', 'complete'), ('OR', 'pending'),
  ('PJC', 'cancelled'), ('PJC', 'complete'), ('PJC', 'open'),
  ('PO', 'approved'), ('PO', 'cancelled'), ('PO', 'closed'), ('PO', 'draft'), ('PO', 'partially_received'), ('PO', 'pending_approval'), ('PO', 'received'), ('PO', 'sent'),
  ('PQC', 'cancelled'), ('PQC', 'decided'),
  ('PR', 'cancelled'), ('PR', 'closed'), ('PR', 'debit_note_raised'), ('PR', 'draft'), ('PR', 'replacement_pending'), ('PR', 'sent'),
  ('PRD', 'cancelled'), ('PRD', 'posted'),
  ('PRQ', 'approved'), ('PRQ', 'cancelled'), ('PRQ', 'closed'), ('PRQ', 'draft'), ('PRQ', 'fulfilled'), ('PRQ', 'pending_approval'), ('PRQ', 'rejected'), ('PRQ', 'under_review'),
  ('PS', 'approved'), ('PS', 'cancelled'), ('PS', 'correction_required'), ('PS', 'done'), ('PS', 'draft'), ('PS', 'pending'), ('PS', 'rejected'), ('PS', 'responded'), ('PS', 'reused'), ('PS', 'sent'), ('PS', 'viewed'),
  ('QR', 'cancelled'), ('QR', 'pending'), ('QR', 'sent_back'), ('QR', 'sent_for_po'),
  ('QT', 'current'), ('QT', 'removed'),
  ('RFQ', 'cancelled'), ('RFQ', 'closed'), ('RFQ', 'draft'), ('RFQ', 'sent'), ('RFQ', 'sent_for_review'),
  ('SCS', 'cancelled'), ('SCS', 'posted'),
  ('SOB', 'cancelled'), ('SOB', 'complete'), ('SOB', 'pending'), ('SOB', 'pending_approval'),
  ('TJC', 'cancelled'), ('TJC', 'open'),
  ('TRF', 'cancelled'), ('TRF', 'draft'), ('TRF', 'submitted')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "meta"."doc_type_statuses" ("doc_type", "status") SELECT DISTINCT "doc_type", "status" FROM "documents" ON CONFLICT DO NOTHING;
--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_status_fk" FOREIGN KEY ("doc_type", "status") REFERENCES "meta"."doc_type_statuses" ("doc_type", "status") ON DELETE NO ACTION ON UPDATE NO ACTION;
