-- Manufacturing rebuild F13 (backend/docs/manufacturing-erp-flow.md): the machine screen's timer (ERPNext: the Job
-- Card's time logs, Start / Pause / Complete). Each run of an Operation Card on a machine from-to; one running per
-- machine and per card; entered with the card's entry it became
CREATE TABLE "operation_card_timers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"opc_id" uuid NOT NULL,
	"machine_id" uuid NOT NULL,
	"operator_id" uuid,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"row_id" uuid,
	"started_by" uuid,
	CONSTRAINT "operation_card_timers_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "operation_card_timers_times" CHECK ("operation_card_timers"."ended_at" is null or "operation_card_timers"."ended_at" >= "operation_card_timers"."started_at")
);
--> statement-breakpoint
ALTER TABLE "operation_card_timers" ADD CONSTRAINT "operation_card_timers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_card_timers" ADD CONSTRAINT "operation_card_timers_opc_fk" FOREIGN KEY ("tenant_id","opc_id") REFERENCES "public"."operation_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_card_timers" ADD CONSTRAINT "operation_card_timers_machine_fk" FOREIGN KEY ("tenant_id","machine_id") REFERENCES "public"."machines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_card_timers" ADD CONSTRAINT "operation_card_timers_operator_fk" FOREIGN KEY ("tenant_id","operator_id") REFERENCES "public"."floor_people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operation_card_timers" ADD CONSTRAINT "operation_card_timers_row_fk" FOREIGN KEY ("tenant_id","row_id") REFERENCES "public"."operation_card_rows"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "operation_card_timers_opc" ON "operation_card_timers" USING btree ("tenant_id","opc_id");--> statement-breakpoint
CREATE UNIQUE INDEX "operation_card_timers_running_machine" ON "operation_card_timers" USING btree ("tenant_id","machine_id") WHERE "operation_card_timers"."ended_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "operation_card_timers_running_card" ON "operation_card_timers" USING btree ("tenant_id","opc_id") WHERE "operation_card_timers"."ended_at" is null;--> statement-breakpoint
ALTER TABLE "operation_card_timers" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "operation_card_timers" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "operation_card_timers" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
