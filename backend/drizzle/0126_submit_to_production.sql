-- Manufacturing rebuild F2 (backend/docs/manufacturing-erp-flow.md): a Job Card submitted to production (ERPNext: the
-- Work Order's submit) keeps its check as it stood; its Operation Cards (ERPNext: Job Cards, one per operation) are made
-- then, from its planned steps
CREATE TABLE "job_card_submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"checks" jsonb NOT NULL,
	"warning_reason" text,
	"submitted_by" uuid,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"withdrawn_by" uuid,
	"withdrawn_at" timestamp with time zone,
	"withdraw_reason" text,
	CONSTRAINT "job_card_submissions_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "job_card_submissions" ADD CONSTRAINT "job_card_submissions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_submissions" ADD CONSTRAINT "job_card_submissions_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_submissions" ADD CONSTRAINT "job_card_submissions_by_fk" FOREIGN KEY ("tenant_id","submitted_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_submissions" ADD CONSTRAINT "job_card_submissions_withdrawn_by_fk" FOREIGN KEY ("tenant_id","withdrawn_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_card_submissions_card" ON "job_card_submissions" USING btree ("tenant_id","card_id");--> statement-breakpoint
CREATE UNIQUE INDEX "job_card_submissions_one_open" ON "job_card_submissions" USING btree ("card_id") WHERE "job_card_submissions"."withdrawn_at" is null;--> statement-breakpoint
ALTER TABLE "job_card_submissions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_card_submissions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_card_submissions" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE TABLE "operation_cards" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"submission_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"operation" text NOT NULL,
	"side" text,
	"pass_no" integer DEFAULT 1 NOT NULL,
	"colours" integer,
	"sob_id" uuid,
	"required" boolean DEFAULT false NOT NULL,
	"routing_step_seq" integer NOT NULL,
	"machine_id" uuid,
	"outside" boolean DEFAULT false NOT NULL,
	"supplier_id" uuid,
	"unit_in" text NOT NULL,
	"unit_out" text NOT NULL,
	"planned_in" numeric(14, 3) NOT NULL,
	"allowance" numeric(14, 3) DEFAULT '0' NOT NULL,
	"planned_out" numeric(14, 3) NOT NULL,
	"setup_minutes" numeric(10, 2),
	"run_minutes" numeric(10, 2),
	"tool_steps" text[] DEFAULT '{}'::text[] NOT NULL,
	"estimates" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "operation_cards_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "operation_cards_quantities" CHECK ("operation_cards"."planned_in" >= 0 and "operation_cards"."planned_out" >= 0 and "operation_cards"."allowance" >= 0 and "operation_cards"."seq" > 0),
	CONSTRAINT "operation_cards_outside" CHECK ("operation_cards"."outside" = ("operation_cards"."supplier_id" is not null)),
	CONSTRAINT "operation_cards_side" CHECK ("operation_cards"."side" is null or "operation_cards"."side" in ('front', 'back')),
	CONSTRAINT "operation_cards_units" CHECK ("operation_cards"."unit_in" in ('Sheets', 'Pcs') and "operation_cards"."unit_out" in ('Sheets', 'Pcs'))
);
--> statement-breakpoint
ALTER TABLE "operation_cards" ADD CONSTRAINT "operation_cards_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_cards" ADD CONSTRAINT "operation_cards_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_cards" ADD CONSTRAINT "operation_cards_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_cards" ADD CONSTRAINT "operation_cards_submission_fk" FOREIGN KEY ("tenant_id","submission_id") REFERENCES "public"."job_card_submissions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_cards" ADD CONSTRAINT "operation_cards_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_cards" ADD CONSTRAINT "operation_cards_sob_fk" FOREIGN KEY ("tenant_id","sob_id") REFERENCES "public"."sales_order_bookings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_cards" ADD CONSTRAINT "operation_cards_machine_fk" FOREIGN KEY ("tenant_id","machine_id") REFERENCES "public"."machines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_cards" ADD CONSTRAINT "operation_cards_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "operation_cards_seq" ON "operation_cards" USING btree ("submission_id","seq");--> statement-breakpoint
CREATE INDEX "operation_cards_card" ON "operation_cards" USING btree ("tenant_id","card_id");--> statement-breakpoint
CREATE INDEX "operation_cards_machine" ON "operation_cards" USING btree ("tenant_id","machine_id");--> statement-breakpoint
ALTER TABLE "operation_cards" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "operation_cards" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "operation_cards" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
