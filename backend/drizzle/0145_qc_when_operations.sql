-- A check list's parameter asked only of a job with one of its steps (the ten-order scenario: every box's final check
-- asked "Glue bond", also of the boxes not pasted). Empty: asked of every job, as before
ALTER TABLE "qc_check_list_parameters" ADD COLUMN "when_operations" text[] DEFAULT '{}'::text[] NOT NULL;
