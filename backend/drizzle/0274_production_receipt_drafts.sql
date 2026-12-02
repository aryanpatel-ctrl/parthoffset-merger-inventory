-- Production Receipt drafts (owner 2026-12-02, ERPNext: the Work Order's Finish makes a draft Manufacture entry, Submit
-- posts it): when a job's production is finished (every step of its plan completed) its receipt is drafted by itself,
-- each product's pieces, the scrap and "last receipt" filled in; nothing moves until Submit. A part receipt is drafted the
-- same way from the Work Order. The draft keeps the receipt's number (a PRD document, status draft): its Submit makes the
-- receipt under it (production_receipts), its Cancel cancels it. At most one open draft a job
CREATE TABLE "production_receipt_drafts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"receipt_date" date NOT NULL,
	"final" boolean DEFAULT false NOT NULL,
	"lines" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"scrap_kg" numeric(14, 3),
	"note" text,
	"auto" boolean DEFAULT false NOT NULL,
	"closed_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "production_receipt_drafts_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "production_receipt_drafts_scrap" CHECK ("scrap_kg" is null or "scrap_kg" >= 0),
	CONSTRAINT "production_receipt_drafts_note" CHECK ("note" is null or length("note") <= 1000)
);
--> statement-breakpoint
ALTER TABLE "production_receipt_drafts" ADD CONSTRAINT "production_receipt_drafts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "production_receipt_drafts" ADD CONSTRAINT "production_receipt_drafts_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "production_receipt_drafts" ADD CONSTRAINT "production_receipt_drafts_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "production_receipt_drafts" ADD CONSTRAINT "production_receipt_drafts_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "production_receipt_drafts" ADD CONSTRAINT "production_receipt_drafts_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "production_receipt_drafts_company_id_fk_idx" ON "production_receipt_drafts" USING btree ("tenant_id","company_id");
--> statement-breakpoint
CREATE INDEX "production_receipt_drafts_plant_id_fk_idx" ON "production_receipt_drafts" USING btree ("tenant_id","plant_id");
--> statement-breakpoint
CREATE INDEX "production_receipt_drafts_card_id_fk_idx" ON "production_receipt_drafts" USING btree ("tenant_id","card_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "production_receipt_drafts_one_open" ON "production_receipt_drafts" USING btree ("card_id") WHERE "closed_at" is null;
--> statement-breakpoint
CREATE TRIGGER "production_receipt_drafts_updated_at" BEFORE UPDATE ON "production_receipt_drafts" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "production_receipt_drafts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "production_receipt_drafts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "production_receipt_drafts" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
INSERT INTO "meta"."doc_type_statuses" (doc_type, status) VALUES ('PRD', 'draft') ON CONFLICT DO NOTHING;
