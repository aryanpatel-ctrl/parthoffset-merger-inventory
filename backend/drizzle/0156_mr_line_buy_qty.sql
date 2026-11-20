-- The reviewer's choice on a Review line (owner 2026-11-19): how much is bought rather than taken from stock
ALTER TABLE "mr_lines" ADD COLUMN "buy_qty" numeric(18, 3);--> statement-breakpoint
ALTER TABLE "mr_lines" ADD CONSTRAINT "mr_lines_buy_qty" CHECK ("mr_lines"."buy_qty" is null or "mr_lines"."buy_qty" >= 0);
