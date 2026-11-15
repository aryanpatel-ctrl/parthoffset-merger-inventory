-- Manufacturing rebuild F12 (backend/docs/manufacturing-erp-flow.md): machine planning (ERPNext: capacity planning,
-- the Workstation's working hours and the Holiday List). An Operation Card is booked on its machine from-to; a plant
-- keeps its holidays
ALTER TABLE "operation_cards" ADD COLUMN "planned_start" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "operation_cards" ADD COLUMN "planned_end" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "operation_cards" ADD COLUMN "booked_by" uuid;--> statement-breakpoint
ALTER TABLE "operation_cards" ADD COLUMN "booked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "operation_cards" ADD CONSTRAINT "operation_cards_booking" CHECK (("operation_cards"."planned_start" is null) = ("operation_cards"."planned_end" is null) and ("operation_cards"."planned_end" is null or "operation_cards"."planned_end" >= "operation_cards"."planned_start"));--> statement-breakpoint
CREATE INDEX "operation_cards_booked" ON "operation_cards" USING btree ("tenant_id","machine_id","planned_start") WHERE "operation_cards"."planned_start" is not null;--> statement-breakpoint
CREATE TABLE "plant_holidays" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"day" date NOT NULL,
	"name" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plant_holidays_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "plant_holidays" ADD CONSTRAINT "plant_holidays_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plant_holidays" ADD CONSTRAINT "plant_holidays_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "plant_holidays_day" ON "plant_holidays" USING btree ("tenant_id","plant_id","day");--> statement-breakpoint
ALTER TABLE "plant_holidays" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "plant_holidays" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "plant_holidays" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
