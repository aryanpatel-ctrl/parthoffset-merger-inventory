-- Owner 2026-12-02: an Operation Card entry's waste is worked out (what the step may take less its good) and takes no
-- reason: a waste line's reason is optional (one given is still a waste reason, by its foreign key)
ALTER TABLE "operation_card_row_waste" ALTER COLUMN "reason_id" DROP NOT NULL;
