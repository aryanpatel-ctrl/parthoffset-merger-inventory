ALTER TABLE "job_card_stock_checks" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "job_card_stock_checks" CASCADE;--> statement-breakpoint
ALTER TABLE "job_cards" DROP CONSTRAINT "job_cards_flow";--> statement-breakpoint
ALTER TABLE "job_cards" DROP COLUMN "flow";--> statement-breakpoint
DELETE FROM "settings" WHERE "key" IN ('manufacturing.enabled', 'manufacturing.start_date');
