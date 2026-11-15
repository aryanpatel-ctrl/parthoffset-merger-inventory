-- Manufacturing rebuild F11 (backend/docs/manufacturing-erp-flow.md): rework, reprint, cancelled products (ERPNext:
-- Corrective Job Card). An Operation Card is a step of the job's plan, a corrective one (rework at a step) or a rework
-- of rejected finished goods; a reprint asks extra sheets; a product of a ganged job may be stopped
ALTER TABLE "operation_cards" ADD COLUMN "kind" text DEFAULT 'step' NOT NULL;--> statement-breakpoint
ALTER TABLE "operation_cards" ADD COLUMN "corrects_id" uuid;--> statement-breakpoint
ALTER TABLE "operation_cards" ADD COLUMN "rework_of" jsonb;--> statement-breakpoint
ALTER TABLE "operation_cards" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "operation_cards" ADD CONSTRAINT "operation_cards_kind" CHECK ("operation_cards"."kind" in ('step', 'corrective', 'rework'));--> statement-breakpoint
ALTER TABLE "operation_cards" ADD CONSTRAINT "operation_cards_corrects_fk" FOREIGN KEY ("tenant_id","corrects_id") REFERENCES "public"."operation_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_receipts" ADD COLUMN "rework_card_id" uuid;--> statement-breakpoint
ALTER TABLE "production_receipts" ADD COLUMN "leftover_doc_id" uuid;--> statement-breakpoint
ALTER TABLE "production_receipts" ADD CONSTRAINT "production_receipts_rework_card_fk" FOREIGN KEY ("tenant_id","rework_card_id") REFERENCES "public"."operation_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE TABLE "job_reprints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"sheets" integer NOT NULL,
	"reason_id" uuid NOT NULL,
	"note" text,
	"mr_id" uuid,
	"reopened_opc_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_reprints_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "job_reprints_sheets" CHECK ("job_reprints"."sheets" > 0)
);
--> statement-breakpoint
ALTER TABLE "job_reprints" ADD CONSTRAINT "job_reprints_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_reprints" ADD CONSTRAINT "job_reprints_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_reprints" ADD CONSTRAINT "job_reprints_reason_fk" FOREIGN KEY ("tenant_id","reason_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_reprints_card" ON "job_reprints" USING btree ("tenant_id","card_id");--> statement-breakpoint
ALTER TABLE "job_reprints" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_reprints" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_reprints" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE TABLE "job_product_stops" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"sob_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"cancelled_opc_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"stopped_by" uuid,
	"stopped_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resumed_by" uuid,
	"resumed_at" timestamp with time zone,
	CONSTRAINT "job_product_stops_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "job_product_stops" ADD CONSTRAINT "job_product_stops_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_product_stops" ADD CONSTRAINT "job_product_stops_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "job_product_stops_open" ON "job_product_stops" USING btree ("tenant_id","card_id","sob_id") WHERE "job_product_stops"."resumed_at" is null;--> statement-breakpoint
ALTER TABLE "job_product_stops" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_product_stops" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_product_stops" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
