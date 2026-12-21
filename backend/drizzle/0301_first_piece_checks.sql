-- First-piece QC (owner 2026-12-20, plan.txt Step 16 and rule 6: "required first-piece approval must occur before mass
-- production"). A process ticked on the Process Master (first_piece_check) has its in-house steps' good output refused
-- until QC passed a first piece of that step: after make-ready the operator asks (Request first piece QC, QC's people are
-- told); QC marks the process's QC template Pass or Defect, or passes / fails it; a fail asks again after the machine is
-- set right. Setup waste may be entered before it (an entry with no good). One row per ask: requested → passed | failed
ALTER TABLE "operation_requirements" ADD COLUMN "first_piece_check" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
CREATE TABLE "first_piece_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"opc_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"checks" jsonb,
	"note" text,
	"requested_by" uuid,
	"requested_at" timestamp with time zone,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "first_piece_checks_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "first_piece_checks_status" CHECK ("status" in ('requested', 'passed', 'failed')),
	CONSTRAINT "first_piece_checks_decided" CHECK (("status" = 'requested') = ("decided_at" is null)),
	CONSTRAINT "first_piece_checks_checks" CHECK ("checks" is null or jsonb_typeof("checks") = 'array'),
	CONSTRAINT "first_piece_checks_note" CHECK ("note" is null or length("note") <= 500)
);
--> statement-breakpoint
ALTER TABLE "first_piece_checks" ADD CONSTRAINT "first_piece_checks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id");--> statement-breakpoint
ALTER TABLE "first_piece_checks" ADD CONSTRAINT "first_piece_checks_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "first_piece_checks" ADD CONSTRAINT "first_piece_checks_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "first_piece_checks" ADD CONSTRAINT "first_piece_checks_opc_fk" FOREIGN KEY ("tenant_id","opc_id") REFERENCES "public"."operation_cards"("tenant_id","id");--> statement-breakpoint
ALTER TABLE "first_piece_checks" ADD CONSTRAINT "first_piece_checks_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id");--> statement-breakpoint
CREATE INDEX "first_piece_checks_company_id_fk_idx" ON "first_piece_checks" USING btree ("tenant_id","company_id");--> statement-breakpoint
CREATE INDEX "first_piece_checks_plant_id_fk_idx" ON "first_piece_checks" USING btree ("tenant_id","plant_id");--> statement-breakpoint
CREATE INDEX "first_piece_checks_opc_id_fk_idx" ON "first_piece_checks" USING btree ("tenant_id","opc_id");--> statement-breakpoint
CREATE INDEX "first_piece_checks_card_id_fk_idx" ON "first_piece_checks" USING btree ("tenant_id","card_id");--> statement-breakpoint
CREATE TRIGGER "first_piece_checks_updated_at" BEFORE UPDATE ON "first_piece_checks" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "first_piece_checks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "first_piece_checks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "first_piece_checks" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
