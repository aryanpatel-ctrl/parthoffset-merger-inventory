-- A corrective Operation Card that reworks what its step wasted (owner 2026-12-12: rework fed no step): its good goes
-- on to the next step, never more than the step wasted. Others (pieces already counted good) feed nothing, as before
ALTER TABLE "operation_cards" ADD COLUMN "reworks_waste" boolean DEFAULT false NOT NULL;
