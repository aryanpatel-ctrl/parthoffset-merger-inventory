ALTER TABLE "outbound_messages" ADD COLUMN "delivery_status" text;--> statement-breakpoint
ALTER TABLE "outbound_messages" ADD COLUMN "delivered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "outbound_messages" ADD COLUMN "read_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "outbound_messages_provider" ON "outbound_messages" USING btree ("tenant_id","provider_message_id");--> statement-breakpoint
CREATE INDEX "outbound_messages_recipient" ON "outbound_messages" USING btree ("tenant_id","channel","recipient","created_at");--> statement-breakpoint
ALTER TABLE "outbound_messages" ADD CONSTRAINT "outbound_messages_delivery" CHECK ("outbound_messages"."delivery_status" is null or "outbound_messages"."delivery_status" in ('sent', 'delivered', 'read', 'failed'));