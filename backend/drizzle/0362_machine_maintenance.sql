-- Planned maintenance (the architecture flow, APS: a job cannot be scheduled during planned maintenance): a machine's time
-- kept for it; while planned no card is placed over it on the Shop Floor
CREATE TABLE "machine_maintenance" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"machine_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"work" text NOT NULL,
	"status" text DEFAULT 'planned' NOT NULL,
	"note" text,
	"closed_at" timestamp with time zone,
	"closed_by" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "machine_maintenance_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "machine_maintenance_time" CHECK ("machine_maintenance"."ends_at" > "machine_maintenance"."starts_at"),
	CONSTRAINT "machine_maintenance_status" CHECK ("machine_maintenance"."status" in ('planned', 'done', 'cancelled') and ("machine_maintenance"."status" = 'planned') = ("machine_maintenance"."closed_at" is null)),
	CONSTRAINT "machine_maintenance_texts" CHECK (length(btrim("machine_maintenance"."work")) between 1 and 500 and ("machine_maintenance"."note" is null or length("machine_maintenance"."note") <= 500))
);
--> statement-breakpoint
ALTER TABLE "machine_maintenance" ADD CONSTRAINT "machine_maintenance_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "machine_maintenance" ADD CONSTRAINT "machine_maintenance_machine_fk" FOREIGN KEY ("tenant_id","machine_id") REFERENCES "public"."machines"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "machine_maintenance_machine_fk_idx" ON "machine_maintenance" USING btree ("tenant_id","machine_id","starts_at");
--> statement-breakpoint
ALTER TABLE "machine_maintenance" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "machine_maintenance" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "machine_maintenance" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
