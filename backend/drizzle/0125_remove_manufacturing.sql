-- Manufacturing rebuilt on the ERPNext flow (2026-11-13, backend/docs/manufacturing-erp-flow.md, F0): the old one goes
-- completely, carrying nothing. A Job Card released or past it is open again; the release records, holds and job steps
-- go with their tables; the manufacturing settings and the floor-stock setting go with their definitions. Row-level
-- security set aside for the clean-up (the owner role)
ALTER TABLE "documents" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "settings" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
UPDATE "documents" SET "status" = 'open', "updated_at" = now() WHERE "doc_type" = 'JC' AND "status" IN ('released', 'in_production', 'produced');--> statement-breakpoint
DELETE FROM "settings" WHERE "key" LIKE 'manufacturing.%' OR "key" = 'stock.floor_use_at_entry';--> statement-breakpoint
DROP TABLE "job_card_operations";--> statement-breakpoint
DROP TABLE "job_card_holds";--> statement-breakpoint
DROP TABLE "job_card_releases";--> statement-breakpoint
ALTER TABLE "settings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;
