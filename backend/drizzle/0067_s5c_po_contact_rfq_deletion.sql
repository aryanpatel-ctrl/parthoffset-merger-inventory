ALTER TABLE "purchase_orders" ADD COLUMN "contact_person" text;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD COLUMN "contact_phone" text;--> statement-breakpoint
ALTER TABLE "rfqs" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "rfqs" ADD COLUMN "deleted_by" uuid;