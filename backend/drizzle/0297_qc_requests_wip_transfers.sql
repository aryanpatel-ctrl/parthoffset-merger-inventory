-- The final flow (owner 2026-12-14: production, QC approval and transfer are separate events).
-- 1. An IPQC Request (IPQC-YYYY-####): a step's Complete (an entry with good output, of a process whose QC is required)
--    asks QC to inspect that output batch. Pending → Inspected (its check decided all of it); back to Pending when that
--    check is cancelled; Cancelled when its entry is reversed. opc_id: the step it counts for; source_opc_id and row_id:
--    the card and entry that raised it (a corrective card's, for reworked pieces)
-- 2. An in-process check's fourth bucket: Rework (with Accepted, Rejected and On hold, its request's whole quantity)
-- 3. A WIP Transfer (WTR-YYYY-####): accepted output of a step sent to the next step, In Transit → Received by the next
--    step (only received output may be worked there); Cancelled while in transit. An outward step's challan is its own
--    movement (no transfer)
CREATE TABLE "process_qc_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"opc_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"source_opc_id" uuid NOT NULL,
	"row_id" uuid NOT NULL,
	"quantity" numeric(14, 3) NOT NULL,
	"unit" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "process_qc_requests_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "process_qc_requests_row" UNIQUE("tenant_id","row_id"),
	CONSTRAINT "process_qc_requests_qty" CHECK ("quantity" > 0)
);
--> statement-breakpoint
ALTER TABLE "process_qc_requests" ADD CONSTRAINT "process_qc_requests_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");--> statement-breakpoint
ALTER TABLE "process_qc_requests" ADD CONSTRAINT "process_qc_requests_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "process_qc_requests" ADD CONSTRAINT "process_qc_requests_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "process_qc_requests" ADD CONSTRAINT "process_qc_requests_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "process_qc_requests" ADD CONSTRAINT "process_qc_requests_opc_fk" FOREIGN KEY ("tenant_id","opc_id") REFERENCES "public"."operation_cards"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "process_qc_requests" ADD CONSTRAINT "process_qc_requests_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "process_qc_requests" ADD CONSTRAINT "process_qc_requests_source_opc_fk" FOREIGN KEY ("tenant_id","source_opc_id") REFERENCES "public"."operation_cards"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "process_qc_requests" ADD CONSTRAINT "process_qc_requests_row_fk" FOREIGN KEY ("tenant_id","row_id") REFERENCES "public"."operation_card_rows"("tenant_id","id");--> statement-breakpoint
CREATE INDEX "process_qc_requests_company_id_fk_idx" ON "process_qc_requests" USING btree ("tenant_id","company_id");--> statement-breakpoint
CREATE INDEX "process_qc_requests_plant_id_fk_idx" ON "process_qc_requests" USING btree ("tenant_id","plant_id");--> statement-breakpoint
CREATE INDEX "process_qc_requests_opc_id_fk_idx" ON "process_qc_requests" USING btree ("tenant_id","opc_id");--> statement-breakpoint
CREATE INDEX "process_qc_requests_card_id_fk_idx" ON "process_qc_requests" USING btree ("tenant_id","card_id");--> statement-breakpoint
CREATE INDEX "process_qc_requests_source_opc_id_fk_idx" ON "process_qc_requests" USING btree ("tenant_id","source_opc_id");--> statement-breakpoint
CREATE TRIGGER "process_qc_requests_updated_at" BEFORE UPDATE ON "process_qc_requests" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "process_qc_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "process_qc_requests" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "process_qc_requests" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
INSERT INTO "meta"."doc_type_statuses" (doc_type, status) VALUES ('IPQC', 'pending'), ('IPQC', 'inspected'), ('IPQC', 'cancelled') ON CONFLICT DO NOTHING;--> statement-breakpoint
ALTER TABLE "process_quality_checks" ADD COLUMN "rework" numeric(14, 3);--> statement-breakpoint
ALTER TABLE "process_quality_checks" ADD COLUMN "request_id" uuid;--> statement-breakpoint
ALTER TABLE "process_quality_checks" ADD CONSTRAINT "process_quality_checks_request_fk" FOREIGN KEY ("tenant_id","request_id") REFERENCES "public"."process_qc_requests"("tenant_id","id");--> statement-breakpoint
CREATE INDEX "process_quality_checks_request_id_fk_idx" ON "process_quality_checks" USING btree ("tenant_id","request_id");--> statement-breakpoint
ALTER TABLE "process_quality_checks" ADD CONSTRAINT "process_quality_checks_rework" CHECK ("rework" IS NULL OR ("rework" >= 0 AND "accepted" IS NOT NULL));--> statement-breakpoint
CREATE TABLE "wip_transfers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"from_opc_id" uuid NOT NULL,
	"to_opc_id" uuid NOT NULL,
	"quantity" numeric(14, 3) NOT NULL,
	"unit" text NOT NULL,
	"check_id" uuid,
	"note" text,
	"received_by" uuid,
	"received_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wip_transfers_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "wip_transfers_qty" CHECK ("quantity" > 0),
	CONSTRAINT "wip_transfers_steps" CHECK ("from_opc_id" <> "to_opc_id"),
	CONSTRAINT "wip_transfers_note" CHECK ("note" is null or length("note") <= 1000)
);
--> statement-breakpoint
ALTER TABLE "wip_transfers" ADD CONSTRAINT "wip_transfers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");--> statement-breakpoint
ALTER TABLE "wip_transfers" ADD CONSTRAINT "wip_transfers_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "wip_transfers" ADD CONSTRAINT "wip_transfers_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "wip_transfers" ADD CONSTRAINT "wip_transfers_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "wip_transfers" ADD CONSTRAINT "wip_transfers_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "wip_transfers" ADD CONSTRAINT "wip_transfers_from_opc_fk" FOREIGN KEY ("tenant_id","from_opc_id") REFERENCES "public"."operation_cards"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "wip_transfers" ADD CONSTRAINT "wip_transfers_to_opc_fk" FOREIGN KEY ("tenant_id","to_opc_id") REFERENCES "public"."operation_cards"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "wip_transfers" ADD CONSTRAINT "wip_transfers_check_fk" FOREIGN KEY ("tenant_id","check_id") REFERENCES "public"."process_quality_checks"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "wip_transfers" ADD CONSTRAINT "wip_transfers_received_by_fk" FOREIGN KEY ("tenant_id","received_by") REFERENCES "public"."users"("tenant_id","id");--> statement-breakpoint
CREATE INDEX "wip_transfers_company_id_fk_idx" ON "wip_transfers" USING btree ("tenant_id","company_id");--> statement-breakpoint
CREATE INDEX "wip_transfers_plant_id_fk_idx" ON "wip_transfers" USING btree ("tenant_id","plant_id");--> statement-breakpoint
CREATE INDEX "wip_transfers_card_id_fk_idx" ON "wip_transfers" USING btree ("tenant_id","card_id");--> statement-breakpoint
CREATE INDEX "wip_transfers_from_opc_id_fk_idx" ON "wip_transfers" USING btree ("tenant_id","from_opc_id");--> statement-breakpoint
CREATE INDEX "wip_transfers_to_opc_id_fk_idx" ON "wip_transfers" USING btree ("tenant_id","to_opc_id");--> statement-breakpoint
CREATE INDEX "wip_transfers_check_id_fk_idx" ON "wip_transfers" USING btree ("tenant_id","check_id");--> statement-breakpoint
CREATE INDEX "wip_transfers_received_by_fk_idx" ON "wip_transfers" USING btree ("tenant_id","received_by");--> statement-breakpoint
CREATE TRIGGER "wip_transfers_updated_at" BEFORE UPDATE ON "wip_transfers" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "wip_transfers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "wip_transfers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "wip_transfers" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
INSERT INTO "meta"."doc_type_statuses" (doc_type, status) VALUES ('WTR', 'in_transit'), ('WTR', 'received'), ('WTR', 'cancelled') ON CONFLICT DO NOTHING;
