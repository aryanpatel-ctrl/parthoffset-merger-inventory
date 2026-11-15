-- Manufacturing, the second ERPNext review (backend/docs/erpnext-gap-review.md W1, W5, W6):
-- a final receipt's pieces short of the job as its process loss; what a job's stop, completion or close freed of its
-- MRs' holds, to hold again when it goes on; what each receipt charged of each step's machine and labour time
ALTER TABLE "production_receipts" ADD COLUMN "process_loss" numeric(14, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
CREATE TABLE "job_hold_releases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"cause" text NOT NULL,
	"mr_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"released_by" uuid,
	"released_at" timestamp with time zone DEFAULT now() NOT NULL,
	"restored_by" uuid,
	"restored_at" timestamp with time zone,
	CONSTRAINT "job_hold_releases_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "job_hold_releases_cause" CHECK ("job_hold_releases"."cause" in ('stopped', 'completed', 'closed'))
);
--> statement-breakpoint
ALTER TABLE "job_hold_releases" ADD CONSTRAINT "job_hold_releases_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_hold_releases" ADD CONSTRAINT "job_hold_releases_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_hold_releases_card" ON "job_hold_releases" USING btree ("tenant_id","card_id");--> statement-breakpoint
ALTER TABLE "job_hold_releases" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_hold_releases" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_hold_releases" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE TABLE "production_receipt_operations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"receipt_id" uuid NOT NULL,
	"opc_id" uuid NOT NULL,
	"pieces" numeric(14, 3) DEFAULT '0' NOT NULL,
	"cost" numeric(14, 4) DEFAULT '0' NOT NULL,
	CONSTRAINT "production_receipt_operations_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "production_receipt_operations" ADD CONSTRAINT "production_receipt_operations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_receipt_operations" ADD CONSTRAINT "production_receipt_operations_receipt_fk" FOREIGN KEY ("tenant_id","receipt_id") REFERENCES "public"."production_receipts"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_receipt_operations" ADD CONSTRAINT "production_receipt_operations_opc_fk" FOREIGN KEY ("tenant_id","opc_id") REFERENCES "public"."operation_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "production_receipt_operations_opc" ON "production_receipt_operations" USING btree ("tenant_id","opc_id");--> statement-breakpoint
ALTER TABLE "production_receipt_operations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "production_receipt_operations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "production_receipt_operations" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
