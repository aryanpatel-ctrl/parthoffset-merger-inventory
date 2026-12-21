-- An order's own Comment (TEAM's OrderReceived.comment, up to 1000 characters): kept on the order and shown when it is
-- opened again; each change of it is still recorded in the order's history (found 2026-12-21, TEAM compare)
ALTER TABLE "orders_received" ADD COLUMN IF NOT EXISTS "comment" text;
