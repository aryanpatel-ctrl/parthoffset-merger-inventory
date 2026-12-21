-- Owner 2026-12-04: a tool (die, block) sent to a job worker with a Subcontracting Order is out until it is marked
-- returned: where it is, on which order, since when
ALTER TABLE "tools" ADD COLUMN "out_supplier_id" uuid;--> statement-breakpoint
ALTER TABLE "tools" ADD COLUMN "out_order_id" uuid;--> statement-breakpoint
ALTER TABLE "tools" ADD COLUMN "out_since" timestamp with time zone;
