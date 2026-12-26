-- Every tool of Process Approval has its own Received and QC (owner 2026-12-26): a die drawing the designer approves is
-- drawing_approved (still open: the die itself is to come), then received and checked as the rest. approved stays for the
-- dies finished before
INSERT INTO "meta"."doc_type_statuses" (doc_type, status) VALUES ('PS', 'drawing_approved') ON CONFLICT DO NOTHING;
