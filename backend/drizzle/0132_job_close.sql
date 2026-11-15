-- Manufacturing rebuild F8 (backend/docs/manufacturing-erp-flow.md): Return leftovers and Close (ERPNext: Return
-- Components, Close). A closed job keeps its figures as they stood and what its close did, so a Re-open puts it back
CREATE TABLE "job_card_closures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"from_status" text NOT NULL,
	"reason" text NOT NULL,
	"figures" jsonb NOT NULL,
	"freed_mr_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"cancelled_opc_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"closed_by" uuid,
	"closed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reopened_by" uuid,
	"reopened_at" timestamp with time zone,
	"reopen_reason" text,
	CONSTRAINT "job_card_closures_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "job_card_closures" ADD CONSTRAINT "job_card_closures_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_closures" ADD CONSTRAINT "job_card_closures_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_closures" ADD CONSTRAINT "job_card_closures_closed_by_fk" FOREIGN KEY ("tenant_id","closed_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_closures" ADD CONSTRAINT "job_card_closures_reopened_by_fk" FOREIGN KEY ("tenant_id","reopened_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_card_closures_card" ON "job_card_closures" USING btree ("tenant_id","card_id");--> statement-breakpoint
CREATE UNIQUE INDEX "job_card_closures_open" ON "job_card_closures" USING btree ("tenant_id","card_id") WHERE "job_card_closures"."reopened_at" is null;--> statement-breakpoint
ALTER TABLE "job_card_closures" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_card_closures" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_card_closures" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
