-- The Process Master's own list (owner 2026-11-26: "remove current data and use this one process list"): a built-in
-- process may carry the factory's name for it (Cutting for Sheeting) and be off the list (not used for new work)
ALTER TABLE "operation_requirements" ADD COLUMN "label" text;
--> statement-breakpoint
ALTER TABLE "operation_requirements" ADD COLUMN "active" boolean NOT NULL DEFAULT true;
