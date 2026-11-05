ALTER TABLE "items" ADD COLUMN "stock_section" text DEFAULT 'store' NOT NULL;--> statement-breakpoint
UPDATE "items" SET "stock_section" = 'floor' WHERE "item_type" = 'ink';--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_stock_section" CHECK ("items"."stock_section" in ('store', 'floor'));