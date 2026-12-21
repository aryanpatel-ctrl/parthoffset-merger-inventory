-- Rejection Notes (owner 2026-12-04: "QC judges, a note decides"): the pieces QC rejects on job work wait, held, for a
-- decision on a Rejection Note (document RJN-YYYY-####): Rework (a draft rework challan to the same job worker), Scrap
-- (the step's waste, to the scrap yard by weight) or Waste (the step's waste, thrown away: not in the scrap yard).
-- Draft → Submitted; Cancelled (a submitted one only while its rework challan is a draft)
CREATE TABLE "rejection_notes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"challan_id" uuid NOT NULL,
	"inward_no" integer NOT NULL,
	"opc_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"sco_id" uuid,
	"supplier_id" uuid NOT NULL,
	"rejected" numeric(18, 3) NOT NULL,
	"qc_reason" text,
	"rework" numeric(18, 3) DEFAULT '0' NOT NULL,
	"scrap" numeric(18, 3) DEFAULT '0' NOT NULL,
	"waste" numeric(18, 3) DEFAULT '0' NOT NULL,
	"reason_id" uuid,
	"note" text,
	"rework_challan_id" uuid,
	"row_id" uuid,
	"submitted_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rejection_notes_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "rejection_notes_qty" CHECK ("rejected" > 0 and "rework" >= 0 and "scrap" >= 0 and "waste" >= 0),
	CONSTRAINT "rejection_notes_note" CHECK ("note" is null or length("note") <= 1000)
);
--> statement-breakpoint
ALTER TABLE "rejection_notes" ADD CONSTRAINT "rejection_notes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rejection_notes" ADD CONSTRAINT "rejection_notes_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rejection_notes" ADD CONSTRAINT "rejection_notes_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rejection_notes" ADD CONSTRAINT "rejection_notes_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rejection_notes" ADD CONSTRAINT "rejection_notes_challan_fk" FOREIGN KEY ("tenant_id","challan_id") REFERENCES "public"."job_work_challans"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rejection_notes" ADD CONSTRAINT "rejection_notes_opc_fk" FOREIGN KEY ("tenant_id","opc_id") REFERENCES "public"."operation_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rejection_notes" ADD CONSTRAINT "rejection_notes_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rejection_notes" ADD CONSTRAINT "rejection_notes_sco_fk" FOREIGN KEY ("tenant_id","sco_id") REFERENCES "public"."subcontracting_orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rejection_notes" ADD CONSTRAINT "rejection_notes_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rejection_notes" ADD CONSTRAINT "rejection_notes_reason_fk" FOREIGN KEY ("tenant_id","reason_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rejection_notes" ADD CONSTRAINT "rejection_notes_rework_challan_fk" FOREIGN KEY ("tenant_id","rework_challan_id") REFERENCES "public"."job_work_challans"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rejection_notes_company_id_fk_idx" ON "rejection_notes" USING btree ("tenant_id","company_id");--> statement-breakpoint
CREATE INDEX "rejection_notes_plant_id_fk_idx" ON "rejection_notes" USING btree ("tenant_id","plant_id");--> statement-breakpoint
CREATE INDEX "rejection_notes_challan_id_fk_idx" ON "rejection_notes" USING btree ("tenant_id","challan_id");--> statement-breakpoint
CREATE INDEX "rejection_notes_opc_id_fk_idx" ON "rejection_notes" USING btree ("tenant_id","opc_id");--> statement-breakpoint
CREATE INDEX "rejection_notes_card_id_fk_idx" ON "rejection_notes" USING btree ("tenant_id","card_id");--> statement-breakpoint
CREATE INDEX "rejection_notes_sco_id_fk_idx" ON "rejection_notes" USING btree ("tenant_id","sco_id");--> statement-breakpoint
CREATE INDEX "rejection_notes_supplier_id_fk_idx" ON "rejection_notes" USING btree ("tenant_id","supplier_id");--> statement-breakpoint
CREATE INDEX "rejection_notes_reason_id_fk_idx" ON "rejection_notes" USING btree ("tenant_id","reason_id");--> statement-breakpoint
CREATE INDEX "rejection_notes_rework_challan_id_fk_idx" ON "rejection_notes" USING btree ("tenant_id","rework_challan_id");--> statement-breakpoint
CREATE TRIGGER "rejection_notes_updated_at" BEFORE UPDATE ON "rejection_notes" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "rejection_notes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "rejection_notes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "rejection_notes" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
INSERT INTO "meta"."doc_type_statuses" (doc_type, status) VALUES ('RJN', 'draft'), ('RJN', 'submitted'), ('RJN', 'cancelled') ON CONFLICT DO NOTHING;--> statement-breakpoint
-- QC's rejected wait for the note's decision: held
ALTER TABLE "job_work_inwards" DROP CONSTRAINT "job_work_inwards_qc";--> statement-breakpoint
ALTER TABLE "job_work_inwards" ADD CONSTRAINT "job_work_inwards_qc" CHECK (qc_status in ('pending', 'accepted', 'rejected', 'partly') and (rejected_as is null or rejected_as in ('rework', 'waste', 'hold')));--> statement-breakpoint
-- A receipt row may be all short (nothing came back, the rest is not coming: 0284)
ALTER TABLE "subcontracting_receipt_items" DROP CONSTRAINT "subcontracting_receipt_items_qty";--> statement-breakpoint
ALTER TABLE "subcontracting_receipt_items" ADD CONSTRAINT "subcontracting_receipt_items_qty" CHECK ("received_qty" >= 0 and "short_qty" >= 0 and "received_qty" + "short_qty" > 0 and "accepted_qty" >= 0 and "rejected_qty" >= 0);
