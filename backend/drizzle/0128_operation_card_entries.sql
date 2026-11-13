-- Manufacturing rebuild F4 (backend/docs/manufacturing-erp-flow.md): an Operation Card's entries (ERPNext: a Job Card's
-- time logs, typed at a desk), their waste by reason and the floor stock each used
CREATE TABLE "operation_card_rows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"row_no" integer NOT NULL,
	"entry_date" date NOT NULL,
	"shift_id" uuid,
	"machine_id" uuid,
	"operator_id" uuid,
	"crew_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"make_ready_minutes" numeric(10, 2),
	"running_minutes" numeric(10, 2),
	"good" numeric(14, 3) DEFAULT '0' NOT NULL,
	"waste" numeric(14, 3) DEFAULT '0' NOT NULL,
	"final" boolean DEFAULT false NOT NULL,
	"not_accounted" numeric(14, 3) DEFAULT '0' NOT NULL,
	"not_accounted_reason_id" uuid,
	"over_waste_reason_id" uuid,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reversed_by" uuid,
	"reversed_at" timestamp with time zone,
	"reverse_reason" text,
	CONSTRAINT "operation_card_rows_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "operation_card_rows_quantities" CHECK ("operation_card_rows"."good" >= 0 and "operation_card_rows"."waste" >= 0 and "operation_card_rows"."not_accounted" >= 0 and "operation_card_rows"."row_no" > 0)
);
--> statement-breakpoint
ALTER TABLE "operation_card_rows" ADD CONSTRAINT "operation_card_rows_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_card_rows" ADD CONSTRAINT "operation_card_rows_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."operation_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_card_rows" ADD CONSTRAINT "operation_card_rows_machine_fk" FOREIGN KEY ("tenant_id","machine_id") REFERENCES "public"."machines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_card_rows" ADD CONSTRAINT "operation_card_rows_shift_fk" FOREIGN KEY ("tenant_id","shift_id") REFERENCES "public"."shifts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_card_rows" ADD CONSTRAINT "operation_card_rows_operator_fk" FOREIGN KEY ("tenant_id","operator_id") REFERENCES "public"."floor_people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_card_rows" ADD CONSTRAINT "operation_card_rows_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "operation_card_rows_no" ON "operation_card_rows" USING btree ("card_id","row_no");--> statement-breakpoint
CREATE INDEX "operation_card_rows_card" ON "operation_card_rows" USING btree ("tenant_id","card_id");--> statement-breakpoint
CREATE INDEX "operation_card_rows_operator" ON "operation_card_rows" USING btree ("tenant_id","operator_id","entry_date");--> statement-breakpoint
ALTER TABLE "operation_card_rows" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "operation_card_rows" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "operation_card_rows" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE TABLE "operation_card_row_waste" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"row_id" uuid NOT NULL,
	"phase" text NOT NULL,
	"reason_id" uuid NOT NULL,
	"quantity" numeric(14, 3) NOT NULL,
	CONSTRAINT "operation_card_row_waste_phase" CHECK ("operation_card_row_waste"."phase" in ('make_ready', 'running')),
	CONSTRAINT "operation_card_row_waste_quantity" CHECK ("operation_card_row_waste"."quantity" > 0)
);
--> statement-breakpoint
ALTER TABLE "operation_card_row_waste" ADD CONSTRAINT "operation_card_row_waste_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_card_row_waste" ADD CONSTRAINT "operation_card_row_waste_row_fk" FOREIGN KEY ("tenant_id","row_id") REFERENCES "public"."operation_card_rows"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_card_row_waste" ADD CONSTRAINT "operation_card_row_waste_reason_fk" FOREIGN KEY ("tenant_id","reason_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "operation_card_row_waste_row" ON "operation_card_row_waste" USING btree ("tenant_id","row_id");--> statement-breakpoint
ALTER TABLE "operation_card_row_waste" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "operation_card_row_waste" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "operation_card_row_waste" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE TABLE "operation_card_row_materials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"row_id" uuid NOT NULL,
	"mr_id" uuid NOT NULL,
	"mr_line_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"batch" text DEFAULT '' NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"material_doc_id" uuid NOT NULL,
	CONSTRAINT "operation_card_row_materials_quantity" CHECK ("operation_card_row_materials"."quantity" > 0)
);
--> statement-breakpoint
ALTER TABLE "operation_card_row_materials" ADD CONSTRAINT "operation_card_row_materials_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_card_row_materials" ADD CONSTRAINT "operation_card_row_materials_row_fk" FOREIGN KEY ("tenant_id","row_id") REFERENCES "public"."operation_card_rows"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_card_row_materials" ADD CONSTRAINT "operation_card_row_materials_doc_fk" FOREIGN KEY ("tenant_id","material_doc_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "operation_card_row_materials_row" ON "operation_card_row_materials" USING btree ("tenant_id","row_id");--> statement-breakpoint
ALTER TABLE "operation_card_row_materials" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "operation_card_row_materials" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "operation_card_row_materials" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
