-- Manufacturing: a machine's own working hours (ERPNext: the Workstation's working hours); a machine with none works
-- its plant's shifts
CREATE TABLE "machine_working_hours" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"machine_id" uuid NOT NULL,
	"starts_at" time NOT NULL,
	"ends_at" time NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "machine_working_hours_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "machine_working_hours_times" CHECK ("machine_working_hours"."starts_at" <> "machine_working_hours"."ends_at")
);
--> statement-breakpoint
ALTER TABLE "machine_working_hours" ADD CONSTRAINT "machine_working_hours_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "machine_working_hours" ADD CONSTRAINT "machine_working_hours_machine_fk" FOREIGN KEY ("tenant_id","machine_id") REFERENCES "public"."machines"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "machine_working_hours_machine" ON "machine_working_hours" USING btree ("tenant_id","machine_id");--> statement-breakpoint
ALTER TABLE "machine_working_hours" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "machine_working_hours" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "machine_working_hours" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
