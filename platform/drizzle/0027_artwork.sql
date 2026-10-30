CREATE TABLE "artwork_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"artwork_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"token_id" uuid,
	"decision" text NOT NULL,
	"email" text,
	"client_name" text,
	"notes" text,
	"annotations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"attachment_url" text,
	"decided_by" uuid,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "artwork_decisions_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "artwork_decisions_decision" CHECK ("artwork_decisions"."decision" in ('approved', 'correction_required', 'rejected'))
);
--> statement-breakpoint
CREATE TABLE "artwork_reminders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"artwork_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"reminder_no" integer NOT NULL,
	"recipients" text[] NOT NULL,
	"sent_by" uuid,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "artwork_reminders_no_range" CHECK ("artwork_reminders"."reminder_no" between 1 and 5)
);
--> statement-breakpoint
CREATE TABLE "artwork_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"artwork_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"email" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"device_hash" text,
	"device_bound_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_reason" text,
	"replaced_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "artwork_tokens_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "artwork_tokens_kind" CHECK ("artwork_tokens"."kind" in ('client', 'artwork', 'viewer'))
);
--> statement-breakpoint
CREATE TABLE "artwork_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"artwork_id" uuid NOT NULL,
	"entry_no" integer NOT NULL,
	"version_number" integer NOT NULL,
	"kind" text NOT NULL,
	"drive_links" text[] DEFAULT '{}'::text[] NOT NULL,
	"pages" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"image_url" text,
	"attachment_required" boolean DEFAULT false NOT NULL,
	"designer_id" uuid,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "artwork_versions_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "artwork_versions_version" CHECK ("artwork_versions"."version_number" > 0),
	CONSTRAINT "artwork_versions_kind" CHECK ("artwork_versions"."kind" in ('sent', 'internal'))
);
--> statement-breakpoint
CREATE TABLE "artworks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"sob_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"client_artwork_number" text,
	"nvz" text[] DEFAULT '{}'::text[] NOT NULL,
	"other_nvz" text,
	"extra_notes" text,
	"comment" text,
	"correction_revisions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"artwork_email" text,
	"viewer_emails" text[] DEFAULT '{}'::text[] NOT NULL,
	"designer_id" uuid,
	"current_version" integer DEFAULT 0 NOT NULL,
	"approved_at" timestamp with time zone,
	"cancel_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "artworks_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "artworks_current_version" CHECK ("artworks"."current_version" >= 0)
);
--> statement-breakpoint
ALTER TABLE "artwork_decisions" ADD CONSTRAINT "artwork_decisions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artwork_decisions" ADD CONSTRAINT "artwork_decisions_artwork_fk" FOREIGN KEY ("tenant_id","artwork_id") REFERENCES "public"."artworks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artwork_decisions" ADD CONSTRAINT "artwork_decisions_version_fk" FOREIGN KEY ("tenant_id","version_id") REFERENCES "public"."artwork_versions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artwork_decisions" ADD CONSTRAINT "artwork_decisions_token_fk" FOREIGN KEY ("tenant_id","token_id") REFERENCES "public"."artwork_tokens"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artwork_decisions" ADD CONSTRAINT "artwork_decisions_by_fk" FOREIGN KEY ("tenant_id","decided_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artwork_reminders" ADD CONSTRAINT "artwork_reminders_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artwork_reminders" ADD CONSTRAINT "artwork_reminders_artwork_fk" FOREIGN KEY ("tenant_id","artwork_id") REFERENCES "public"."artworks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artwork_reminders" ADD CONSTRAINT "artwork_reminders_version_fk" FOREIGN KEY ("tenant_id","version_id") REFERENCES "public"."artwork_versions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artwork_tokens" ADD CONSTRAINT "artwork_tokens_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artwork_tokens" ADD CONSTRAINT "artwork_tokens_artwork_fk" FOREIGN KEY ("tenant_id","artwork_id") REFERENCES "public"."artworks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artwork_tokens" ADD CONSTRAINT "artwork_tokens_version_fk" FOREIGN KEY ("tenant_id","version_id") REFERENCES "public"."artwork_versions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artwork_tokens" ADD CONSTRAINT "artwork_tokens_replaced_by_fk" FOREIGN KEY ("tenant_id","replaced_by_id") REFERENCES "public"."artwork_tokens"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artwork_versions" ADD CONSTRAINT "artwork_versions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artwork_versions" ADD CONSTRAINT "artwork_versions_artwork_fk" FOREIGN KEY ("tenant_id","artwork_id") REFERENCES "public"."artworks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artwork_versions" ADD CONSTRAINT "artwork_versions_designer_fk" FOREIGN KEY ("tenant_id","designer_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artworks" ADD CONSTRAINT "artworks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artworks" ADD CONSTRAINT "artworks_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artworks" ADD CONSTRAINT "artworks_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artworks" ADD CONSTRAINT "artworks_sob_fk" FOREIGN KEY ("tenant_id","sob_id") REFERENCES "public"."sales_order_bookings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artworks" ADD CONSTRAINT "artworks_order_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."orders_received"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artworks" ADD CONSTRAINT "artworks_designer_fk" FOREIGN KEY ("tenant_id","designer_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "artwork_decisions_one_per_entry" ON "artwork_decisions" USING btree ("version_id");--> statement-breakpoint
CREATE UNIQUE INDEX "artwork_reminders_no" ON "artwork_reminders" USING btree ("version_id","reminder_no");--> statement-breakpoint
CREATE UNIQUE INDEX "artwork_tokens_hash" ON "artwork_tokens" USING btree ("tenant_id","token_hash");--> statement-breakpoint
CREATE INDEX "artwork_tokens_version" ON "artwork_tokens" USING btree ("tenant_id","version_id");--> statement-breakpoint
CREATE UNIQUE INDEX "artwork_versions_entry" ON "artwork_versions" USING btree ("artwork_id","entry_no");--> statement-breakpoint
CREATE INDEX "artworks_sob" ON "artworks" USING btree ("tenant_id","sob_id");--> statement-breakpoint
CREATE INDEX "artworks_order" ON "artworks" USING btree ("tenant_id","order_id");