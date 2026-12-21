-- An ArtWork version's reminders as many as the setting allows (artwork.max_reminders: 1..10). The table's check
-- stopped at 5 since 0027, so a 6th reminder with the setting above 5 failed on save (found 2026-12-21, TEAM compare)
ALTER TABLE "artwork_reminders" DROP CONSTRAINT IF EXISTS "artwork_reminders_no_range";--> statement-breakpoint
ALTER TABLE "artwork_reminders" ADD CONSTRAINT "artwork_reminders_no_range" CHECK ("artwork_reminders"."reminder_no" between 1 and 10);
