-- Manufacturing rebuild F9 (backend/docs/manufacturing-erp-flow.md): Downtime Entry (ERPNext: Downtime Entry), a
-- machine stopped from-to and why
CREATE TABLE "downtime_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"machine_id" uuid NOT NULL,
	"reason_id" uuid NOT NULL,
	"from_at" timestamp with time zone NOT NULL,
	"to_at" timestamp with time zone,
	"operator_id" uuid,
	"shift_id" uuid,
	"opc_id" uuid,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "downtime_entries_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "downtime_entries_times" CHECK ("downtime_entries"."to_at" is null or "downtime_entries"."to_at" > "downtime_entries"."from_at")
);
--> statement-breakpoint
ALTER TABLE "downtime_entries" ADD CONSTRAINT "downtime_entries_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "downtime_entries" ADD CONSTRAINT "downtime_entries_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "downtime_entries" ADD CONSTRAINT "downtime_entries_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "downtime_entries" ADD CONSTRAINT "downtime_entries_machine_fk" FOREIGN KEY ("tenant_id","machine_id") REFERENCES "public"."machines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "downtime_entries" ADD CONSTRAINT "downtime_entries_reason_fk" FOREIGN KEY ("tenant_id","reason_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "downtime_entries" ADD CONSTRAINT "downtime_entries_operator_fk" FOREIGN KEY ("tenant_id","operator_id") REFERENCES "public"."floor_people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "downtime_entries" ADD CONSTRAINT "downtime_entries_shift_fk" FOREIGN KEY ("tenant_id","shift_id") REFERENCES "public"."shifts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "downtime_entries" ADD CONSTRAINT "downtime_entries_opc_fk" FOREIGN KEY ("tenant_id","opc_id") REFERENCES "public"."operation_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "downtime_entries_machine" ON "downtime_entries" USING btree ("tenant_id","machine_id","from_at");--> statement-breakpoint
CREATE INDEX "downtime_entries_plant" ON "downtime_entries" USING btree ("tenant_id","plant_id","from_at");--> statement-breakpoint
CREATE INDEX "downtime_entries_opc" ON "downtime_entries" USING btree ("tenant_id","opc_id");--> statement-breakpoint
ALTER TABLE "downtime_entries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "downtime_entries" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "downtime_entries" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
