-- A product's usual specs (owner 2026-11-17: a repeat order starts from them): its box style and board grain as its SOB
-- keeps them, and the UPS its Job Sheet usually prints. Filled from its first approved SOB and Job Sheet when empty
ALTER TABLE "products" ADD COLUMN "box_style" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "board_direction" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "ups" integer;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_ups" CHECK ("products"."ups" is null or "products"."ups" between 1 and 500);
