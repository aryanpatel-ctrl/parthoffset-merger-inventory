CREATE TABLE "material_calculation_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"calculator_version" integer NOT NULL,
	"sheet_revision" integer NOT NULL,
	"inputs" jsonb NOT NULL,
	"lines" jsonb NOT NULL,
	"unanswered" jsonb NOT NULL,
	"notes" jsonb NOT NULL,
	"shares" jsonb NOT NULL,
	"state" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "material_calculation_snapshots_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "material_calculation_snapshots_state" CHECK ("material_calculation_snapshots"."state" in ('approved', 'review'))
);
--> statement-breakpoint
ALTER TABLE "material_calculation_snapshots" ADD CONSTRAINT "material_calculation_snapshots_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_calculation_snapshots" ADD CONSTRAINT "material_calculation_snapshots_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "material_calculation_snapshots_revision" ON "material_calculation_snapshots" USING btree ("tenant_id","card_id","revision");--> statement-breakpoint
ALTER TABLE "material_calculation_snapshots" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "material_calculation_snapshots" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "material_calculation_snapshots" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
