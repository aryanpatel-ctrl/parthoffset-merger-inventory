-- Manufacturing step 3 (owner 2026-12-24): a work order becomes Ready to schedule by its button once every line of its
-- MR is fully reserved for it (the PDF's Scheduling gate, page 24)
INSERT INTO "meta"."doc_type_statuses" (doc_type, status) VALUES ('WO', 'ready_to_schedule') ON CONFLICT DO NOTHING;
