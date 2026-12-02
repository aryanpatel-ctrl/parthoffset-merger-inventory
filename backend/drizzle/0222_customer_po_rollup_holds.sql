-- Customer PO and Order like ERPNext's Sales Order (report 2026-12-01 items 17 and 19; owner 2026-12-01: the same as
-- ERPNext, in design and in the words on screen).
--  - An Order keeps delivered_qty (ERPNext: Sales Order Item delivered_qty: pieces dispatched less what customers
--    returned, cancelled documents not counted) and per_delivered (min(delivered, ordered) / ordered × 100); a Customer
--    PO keeps per_delivered over its live Orders (ERPNext status_updater: each line up to what it orders). numeric(9,3).
--  - A Customer PO's status follows its Orders as ERPNext's: To Deliver (accepted) → Completed (every live Order closed:
--    delivered, or closed short); no separate "partly" status (ERPNext shows To Deliver and the per_delivered bar).
--    Close (with a reason) closes its open Orders short; Re-open opens them again and works the status out again.
--  - Hold (ERPNext: On Hold) on an Order or a Customer PO (its open Orders with it): reason, who, when. While held or
--    closed, nothing new is made for it (no Job Sheet, MR or dispatch).
--   Backfill: the Orders' and POs' figures from the dispatches and returns as they stand; an accepted PO whose live
--   Orders are all closed becomes completed. Nothing is held.
INSERT INTO "meta"."doc_type_statuses" ("doc_type", "status") VALUES ('CPO', 'completed'), ('CPO', 'closed')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
ALTER TABLE "orders_received" ADD COLUMN "delivered_qty" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "orders_received" ADD COLUMN "per_delivered" numeric(9, 3) DEFAULT '0' NOT NULL;
--> statement-breakpoint
ALTER TABLE "orders_received" ADD COLUMN "held_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "orders_received" ADD COLUMN "held_by" uuid;
--> statement-breakpoint
ALTER TABLE "orders_received" ADD COLUMN "hold_reason" text;
--> statement-breakpoint
ALTER TABLE "orders_received" ADD COLUMN "held_with_cpo" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "customer_pos" ADD COLUMN "per_delivered" numeric(9, 3) DEFAULT '0' NOT NULL;
--> statement-breakpoint
ALTER TABLE "customer_pos" ADD COLUMN "held_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "customer_pos" ADD COLUMN "held_by" uuid;
--> statement-breakpoint
ALTER TABLE "customer_pos" ADD COLUMN "hold_reason" text;
--> statement-breakpoint
ALTER TABLE "orders_received" ADD CONSTRAINT "orders_received_held_by_fk" FOREIGN KEY ("tenant_id", "held_by") REFERENCES "users"("tenant_id", "id");
--> statement-breakpoint
CREATE INDEX "orders_received_held_by_fk_idx" ON "orders_received" USING btree ("tenant_id", "held_by");
--> statement-breakpoint
ALTER TABLE "customer_pos" ADD CONSTRAINT "customer_pos_held_by_fk" FOREIGN KEY ("tenant_id", "held_by") REFERENCES "users"("tenant_id", "id");
--> statement-breakpoint
CREATE INDEX "customer_pos_held_by_fk_idx" ON "customer_pos" USING btree ("tenant_id", "held_by");
--> statement-breakpoint
ALTER TABLE "orders_received" ADD CONSTRAINT "orders_received_hold" CHECK (("held_at" IS NULL) = ("hold_reason" IS NULL) AND ("held_at" IS NULL) = ("held_by" IS NULL) AND ("held_at" IS NOT NULL OR NOT "held_with_cpo"));
--> statement-breakpoint
ALTER TABLE "customer_pos" ADD CONSTRAINT "customer_pos_hold" CHECK (("held_at" IS NULL) = ("hold_reason" IS NULL) AND ("held_at" IS NULL) = ("held_by" IS NULL));
--> statement-breakpoint
-- The figures as they stand
UPDATE "orders_received" o SET "delivered_qty" = greatest(0, x.q),
  "per_delivered" = least(100, round(100.0 * greatest(0, x.q) / o.quantity, 3))
FROM (
  SELECT o2.id,
    coalesce((SELECT sum(dl.quantity) FROM dispatch_lines dl JOIN documents d ON d.id = dl.dispatch_id WHERE dl.order_id = o2.id AND d.status = 'dispatched'), 0)
    - coalesce((SELECT sum(rl.quantity) FROM customer_return_lines rl JOIN documents d ON d.id = rl.return_id WHERE rl.order_id = o2.id AND d.status = 'posted'), 0) AS q
  FROM orders_received o2
) x
WHERE x.id = o.id AND x.q <> 0;
--> statement-breakpoint
ALTER TABLE "orders_received" ADD CONSTRAINT "orders_received_delivered" CHECK ("delivered_qty" >= 0 AND "per_delivered" BETWEEN 0 AND 100);
--> statement-breakpoint
UPDATE "customer_pos" c SET "per_delivered" = x.per
FROM (
  SELECT o.customer_po_id AS id, round(100.0 * sum(least(o.delivered_qty, o.quantity)) / sum(o.quantity), 3) AS per
  FROM orders_received o JOIN documents d ON d.id = o.id
  WHERE o.customer_po_id IS NOT NULL AND d.status <> 'cancelled'
  GROUP BY o.customer_po_id
) x
WHERE x.id = c.id AND x.per > 0;
--> statement-breakpoint
ALTER TABLE "customer_pos" ADD CONSTRAINT "customer_pos_per_delivered" CHECK ("per_delivered" BETWEEN 0 AND 100);
--> statement-breakpoint
-- An accepted PO whose live Orders are all closed is completed (the roll-up keeps it from here)
UPDATE "documents" d SET "status" = 'completed', "updated_at" = now()
FROM (
  SELECT c.id FROM customer_pos c JOIN orders_received o ON o.customer_po_id = c.id JOIN documents od ON od.id = o.id
  WHERE od.status <> 'cancelled' GROUP BY c.id HAVING bool_and(od.status = 'closed')
) x
WHERE d.id = x.id AND d.doc_type = 'CPO' AND d.status = 'accepted';
