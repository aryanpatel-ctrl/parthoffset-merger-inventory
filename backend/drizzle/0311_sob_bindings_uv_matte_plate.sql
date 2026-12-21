-- An SOB's bindings, several where a calendar asks them (the old team's calendar binding: Spiral, Wire-O …; TEAM
-- compare 2026-12-21). binding_id stays the first of them, so the Job Sheet / Job Card snapshots read as before.
ALTER TABLE "sales_order_bookings" ADD COLUMN IF NOT EXISTS "binding_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
UPDATE "sales_order_bookings" SET "binding_ids" = ARRAY["binding_id"] WHERE "binding_id" IS NOT NULL AND cardinality("binding_ids") = 0;--> statement-breakpoint
-- UV Matte needs its own coating plate, as Drip Off does (the old team's Coating Plate made one for each). Only where
-- no coating was ticked by hand since the move (Master › Process Options › Coating: Needs a plate stays the owner's)
UPDATE "process_options" o SET "needs_plate" = true, "updated_at" = now()
  WHERE o."kind" = 'coating' AND o."name" ~* 'uv[[:space:]_-]*matte' AND NOT o."needs_plate"
    AND NOT EXISTS (SELECT 1 FROM "process_options" x WHERE x."tenant_id" = o."tenant_id" AND x."kind" = 'coating' AND x."needs_plate" AND x."name" !~* 'drip[[:space:]_-]*off');
