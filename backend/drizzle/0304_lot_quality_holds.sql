-- Quality Hold of a material lot (owner 2026-12-21, plan.txt step 25: paper with a foreign object found): document
-- QH-YYYY-####, Draft → On hold → Released / Rejected; Cancelled (a draft). On hold, the batch's status is 'held' wherever
-- its stock is (store, floor, a job's work in process, a job worker): never issued, sent or used again; its free stock
-- moved to blocked stock. Rejected: the batch stays out for good ('rejected'), returned to the supplier or scrapped.
ALTER TABLE "stock_batches" DROP CONSTRAINT "stock_batches_status";--> statement-breakpoint
ALTER TABLE "stock_batches" ADD CONSTRAINT "stock_batches_status" CHECK ("stock_batches"."status" in ('usable', 'blocked', 'held', 'rejected'));--> statement-breakpoint
CREATE TABLE "lot_quality_holds" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"batch" text NOT NULL,
	"reason" text NOT NULL,
	"found_at" text,
	"investigation" text,
	"supplier_id" uuid,
	"supplier_complaint" text,
	"status_before" text,
	"placed_at" timestamp with time zone,
	"placed_by" uuid,
	"block_doc_id" uuid,
	"release_doc_id" uuid,
	"decision" text,
	"disposition" text,
	"decision_note" text,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lot_quality_holds_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "lot_quality_holds_decision" CHECK (("decision" is null or "decision" in ('release', 'reject')) and ("disposition" is null or "disposition" in ('return_supplier', 'scrap'))),
	CONSTRAINT "lot_quality_holds_text" CHECK (length("reason") <= 1000 and ("found_at" is null or length("found_at") <= 200) and ("investigation" is null or length("investigation") <= 4000) and ("supplier_complaint" is null or length("supplier_complaint") <= 2000) and ("decision_note" is null or length("decision_note") <= 1000))
);
--> statement-breakpoint
ALTER TABLE "lot_quality_holds" ADD CONSTRAINT "lot_quality_holds_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lot_quality_holds" ADD CONSTRAINT "lot_quality_holds_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lot_quality_holds" ADD CONSTRAINT "lot_quality_holds_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lot_quality_holds" ADD CONSTRAINT "lot_quality_holds_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lot_quality_holds" ADD CONSTRAINT "lot_quality_holds_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lot_quality_holds" ADD CONSTRAINT "lot_quality_holds_batch_fk" FOREIGN KEY ("tenant_id","batch_id") REFERENCES "public"."stock_batches"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lot_quality_holds" ADD CONSTRAINT "lot_quality_holds_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lot_quality_holds" ADD CONSTRAINT "lot_quality_holds_block_doc_fk" FOREIGN KEY ("tenant_id","block_doc_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lot_quality_holds" ADD CONSTRAINT "lot_quality_holds_release_doc_fk" FOREIGN KEY ("tenant_id","release_doc_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lot_quality_holds_company_id_fk_idx" ON "lot_quality_holds" USING btree ("tenant_id","company_id");--> statement-breakpoint
CREATE INDEX "lot_quality_holds_plant_id_fk_idx" ON "lot_quality_holds" USING btree ("tenant_id","plant_id");--> statement-breakpoint
CREATE INDEX "lot_quality_holds_item_id_fk_idx" ON "lot_quality_holds" USING btree ("tenant_id","item_id");--> statement-breakpoint
CREATE INDEX "lot_quality_holds_batch_id_fk_idx" ON "lot_quality_holds" USING btree ("tenant_id","batch_id");--> statement-breakpoint
CREATE INDEX "lot_quality_holds_supplier_id_fk_idx" ON "lot_quality_holds" USING btree ("tenant_id","supplier_id");--> statement-breakpoint
CREATE INDEX "lot_quality_holds_block_doc_id_fk_idx" ON "lot_quality_holds" USING btree ("tenant_id","block_doc_id");--> statement-breakpoint
CREATE INDEX "lot_quality_holds_release_doc_id_fk_idx" ON "lot_quality_holds" USING btree ("tenant_id","release_doc_id");--> statement-breakpoint
CREATE TRIGGER "lot_quality_holds_updated_at" BEFORE UPDATE ON "lot_quality_holds" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "lot_quality_holds" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "lot_quality_holds" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "lot_quality_holds" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
INSERT INTO "meta"."doc_type_statuses" (doc_type, status) VALUES ('QH', 'draft'), ('QH', 'on_hold'), ('QH', 'released'), ('QH', 'rejected'), ('QH', 'cancelled') ON CONFLICT DO NOTHING;--> statement-breakpoint
-- The disposition (release or reject a lot on hold) is its own right; every role that records QC (grn_qc) gets it now
UPDATE "roles" SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest("permissions" || ARRAY['qualityHold_decide']::text[]) AS p
), "updated_at" = now()
WHERE 'grn_qc' = any("permissions") AND NOT ('qualityHold_decide' = any("permissions"));
