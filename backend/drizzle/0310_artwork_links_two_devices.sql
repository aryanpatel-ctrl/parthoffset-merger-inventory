-- An ArtWork approval link as the current app's (TEAM compare 2026-12-21): held by one phone or tablet and one computer
-- while it may still decide (the phone's device id hashed here, the computer's in device_hash as before), and no end
-- date when the company keeps links open (artwork.link_valid_days 0, the new default: links never expire)
ALTER TABLE "artwork_tokens" ADD COLUMN IF NOT EXISTS "mobile_device_hash" text;--> statement-breakpoint
ALTER TABLE "artwork_tokens" ADD COLUMN IF NOT EXISTS "mobile_bound_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "artwork_tokens" ALTER COLUMN "expires_at" DROP NOT NULL;
