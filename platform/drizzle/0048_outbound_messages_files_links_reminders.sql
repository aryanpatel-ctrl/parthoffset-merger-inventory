CREATE TABLE "outbound_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid,
	"channel" text NOT NULL,
	"event_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"doc_type" text,
	"doc_id" uuid,
	"purpose" text NOT NULL,
	"recipient" text NOT NULL,
	"recipient_kind" text NOT NULL,
	"party_id" uuid,
	"cc" text[] DEFAULT '{}'::text[] NOT NULL,
	"blocked_recipients" text[] DEFAULT '{}'::text[] NOT NULL,
	"subject" text NOT NULL,
	"attachments" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"provider_message_id" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "outbound_messages_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "outbound_messages_channel" CHECK ("outbound_messages"."channel" in ('email', 'whatsapp')),
	CONSTRAINT "outbound_messages_status" CHECK ("outbound_messages"."status" in ('queued', 'sent', 'failed', 'skipped'))
);
--> statement-breakpoint
CREATE TABLE "scheduled_reminders" (
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"doc_id" uuid NOT NULL,
	"cycle" text NOT NULL,
	"reminder_no" integer NOT NULL,
	"claimed_at" timestamp with time zone NOT NULL,
	"event_id" uuid,
	CONSTRAINT "scheduled_reminders_tenant_id_kind_doc_id_cycle_reminder_no_pk" PRIMARY KEY("tenant_id","kind","doc_id","cycle","reminder_no"),
	CONSTRAINT "scheduled_reminders_kind" CHECK ("scheduled_reminders"."kind" in ('rfq_auto', 'po_hold', 'po_overdue', 'artwork'))
);
--> statement-breakpoint
CREATE TABLE "shared_document_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"doc_type" text NOT NULL,
	"doc_id" uuid NOT NULL,
	"party_id" uuid,
	"token_hash" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"opened_at" timestamp with time zone,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "stored_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"owner_type" text NOT NULL,
	"owner_id" uuid NOT NULL,
	"file_name" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"sha256" text NOT NULL,
	"storage" text NOT NULL,
	"storage_key" text NOT NULL,
	"uploaded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by" uuid,
	CONSTRAINT "stored_files_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "stored_files_owner_type" CHECK ("stored_files"."owner_type" in ('document', 'company')),
	CONSTRAINT "stored_files_size" CHECK ("stored_files"."size_bytes" > 0)
);
--> statement-breakpoint
ALTER TABLE "outbound_messages" ADD CONSTRAINT "outbound_messages_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_messages" ADD CONSTRAINT "outbound_messages_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scheduled_reminders" ADD CONSTRAINT "scheduled_reminders_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shared_document_links" ADD CONSTRAINT "shared_document_links_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stored_files" ADD CONSTRAINT "stored_files_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stored_files" ADD CONSTRAINT "stored_files_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stored_files" ADD CONSTRAINT "stored_files_uploaded_by_fk" FOREIGN KEY ("tenant_id","uploaded_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "outbound_messages_once" ON "outbound_messages" USING btree ("tenant_id","event_id","channel","recipient","purpose");--> statement-breakpoint
CREATE INDEX "outbound_messages_doc" ON "outbound_messages" USING btree ("tenant_id","doc_id","created_at");--> statement-breakpoint
CREATE INDEX "outbound_messages_recent" ON "outbound_messages" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "shared_document_links_token" ON "shared_document_links" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "shared_document_links_doc" ON "shared_document_links" USING btree ("tenant_id","doc_id");--> statement-breakpoint
CREATE UNIQUE INDEX "stored_files_key" ON "stored_files" USING btree ("storage","storage_key");--> statement-breakpoint
CREATE INDEX "stored_files_owner" ON "stored_files" USING btree ("tenant_id","owner_id");