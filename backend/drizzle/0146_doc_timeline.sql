-- ERPNext-style document history (backend/docs/erp-ui-analytics-plan.md, Phase 1): what kind of entry a change is
-- (save, step, event, print…) and its extra facts (the lifecycle action and its label, the document it was made from,
-- an event's words), and the comments people leave on a document (Frappe: Comment in the form timeline)
ALTER TABLE "change_log" ADD COLUMN "kind" text;--> statement-breakpoint
ALTER TABLE "change_log" ADD COLUMN "meta" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
CREATE TABLE "doc_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"doc_type" text NOT NULL,
	"doc_id" uuid NOT NULL,
	"body" text NOT NULL,
	"user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by" uuid,
	CONSTRAINT "doc_comments_body" CHECK (length(btrim("doc_comments"."body")) between 1 and 4000)
);
--> statement-breakpoint
ALTER TABLE "doc_comments" ADD CONSTRAINT "doc_comments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "doc_comments_doc" ON "doc_comments" USING btree ("tenant_id","doc_id","created_at");--> statement-breakpoint
ALTER TABLE "doc_comments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "doc_comments" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "doc_comments" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
