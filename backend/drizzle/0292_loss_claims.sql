-- Job worker Loss Claims (owner 2026-12-13, the workflow PDF's "keep the service charge and any loss claim on separate
-- records"): what a job worker lost of our work (a Subcontracting Receipt's Short), claimed from them on its own
-- document (LCL-YYYY-####): Draft → Submitted (sent to the job worker) → Settled (recovered, replaced or waived); Cancelled.
-- Its money is settled in the accounts software (owner 2026-11-16: no purchase invoice here)
CREATE TABLE "loss_claims" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"receipt_id" uuid NOT NULL,
	"challan_id" uuid NOT NULL,
	"sco_id" uuid,
	"supplier_id" uuid NOT NULL,
	"opc_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"note" text,
	"outcome" text,
	"outcome_note" text,
	"submitted_at" timestamp with time zone,
	"settled_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loss_claims_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "loss_claims_qty" CHECK ("quantity" > 0),
	CONSTRAINT "loss_claims_outcome" CHECK ("outcome" is null or "outcome" in ('recovered', 'replaced', 'waived')),
	CONSTRAINT "loss_claims_note" CHECK (("note" is null or length("note") <= 1000) and ("outcome_note" is null or length("outcome_note") <= 1000))
);
--> statement-breakpoint
ALTER TABLE "loss_claims" ADD CONSTRAINT "loss_claims_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loss_claims" ADD CONSTRAINT "loss_claims_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loss_claims" ADD CONSTRAINT "loss_claims_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loss_claims" ADD CONSTRAINT "loss_claims_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loss_claims" ADD CONSTRAINT "loss_claims_receipt_fk" FOREIGN KEY ("tenant_id","receipt_id") REFERENCES "public"."subcontracting_receipts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loss_claims" ADD CONSTRAINT "loss_claims_challan_fk" FOREIGN KEY ("tenant_id","challan_id") REFERENCES "public"."job_work_challans"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loss_claims" ADD CONSTRAINT "loss_claims_sco_fk" FOREIGN KEY ("tenant_id","sco_id") REFERENCES "public"."subcontracting_orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loss_claims" ADD CONSTRAINT "loss_claims_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loss_claims" ADD CONSTRAINT "loss_claims_opc_fk" FOREIGN KEY ("tenant_id","opc_id") REFERENCES "public"."operation_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loss_claims" ADD CONSTRAINT "loss_claims_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "loss_claims_company_id_fk_idx" ON "loss_claims" USING btree ("tenant_id","company_id");--> statement-breakpoint
CREATE INDEX "loss_claims_plant_id_fk_idx" ON "loss_claims" USING btree ("tenant_id","plant_id");--> statement-breakpoint
CREATE INDEX "loss_claims_receipt_id_fk_idx" ON "loss_claims" USING btree ("tenant_id","receipt_id");--> statement-breakpoint
CREATE INDEX "loss_claims_challan_id_fk_idx" ON "loss_claims" USING btree ("tenant_id","challan_id");--> statement-breakpoint
CREATE INDEX "loss_claims_sco_id_fk_idx" ON "loss_claims" USING btree ("tenant_id","sco_id");--> statement-breakpoint
CREATE INDEX "loss_claims_supplier_id_fk_idx" ON "loss_claims" USING btree ("tenant_id","supplier_id");--> statement-breakpoint
CREATE INDEX "loss_claims_opc_id_fk_idx" ON "loss_claims" USING btree ("tenant_id","opc_id");--> statement-breakpoint
CREATE INDEX "loss_claims_card_id_fk_idx" ON "loss_claims" USING btree ("tenant_id","card_id");--> statement-breakpoint
CREATE TRIGGER "loss_claims_updated_at" BEFORE UPDATE ON "loss_claims" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "loss_claims" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "loss_claims" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "loss_claims" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
INSERT INTO "meta"."doc_type_statuses" (doc_type, status) VALUES ('LCL', 'draft'), ('LCL', 'submitted'), ('LCL', 'settled'), ('LCL', 'cancelled') ON CONFLICT DO NOTHING;
