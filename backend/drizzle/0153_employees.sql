-- Employees (owner 2026-11-19: the factory's workers): a shop-floor person's mobile and role on the floor
ALTER TABLE "floor_people" ADD COLUMN "mobile" text;--> statement-breakpoint
ALTER TABLE "floor_people" ADD COLUMN "role" text DEFAULT 'operator' NOT NULL;--> statement-breakpoint
ALTER TABLE "floor_people" ADD CONSTRAINT "floor_people_role" CHECK ("floor_people"."role" in ('operator', 'assistant', 'helper', 'supervisor'));--> statement-breakpoint
ALTER TABLE "floor_people" ADD CONSTRAINT "floor_people_mobile" CHECK ("floor_people"."mobile" is null or "floor_people"."mobile" ~ '^[0-9]{10}$');
