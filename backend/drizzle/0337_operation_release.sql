-- Release by operation (owner 2026-12-24): each process order is released on its own card of the Schedule Board, in
-- route order, once its own tools and material are ready (every operation placed first), instead of one release for
-- the whole work order. A work order is Released from its first released operation. Work orders already released or
-- running had every operation released at once: each of their operations is released as of then
ALTER TABLE "work_order_operations" ADD COLUMN "released_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "work_order_operations" ADD COLUMN "released_by" uuid;
--> statement-breakpoint
UPDATE "work_order_operations" o SET "released_at" = coalesce(d.updated_at, now())
  FROM "documents" d WHERE d.id = o.wo_id AND d.status IN ('released', 'running') AND o.released_at IS NULL;
