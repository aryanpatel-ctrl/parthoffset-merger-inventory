ALTER TABLE "scheduled_reminders" DROP CONSTRAINT "scheduled_reminders_kind";--> statement-breakpoint
ALTER TABLE "outbound_messages" ADD COLUMN "blocked_recipients" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "scheduled_reminders" ADD CONSTRAINT "scheduled_reminders_kind" CHECK ("scheduled_reminders"."kind" in ('rfq_auto', 'po_hold', 'po_overdue', 'artwork'));