-- An order put on hold while its work runs (owner 2027-01-02): who stopped, the operator on the floor or the job worker,
-- and when. One kept after the latest hold answers it; kept as written
CREATE TABLE "hold_stops" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"wo_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"job_work_id" uuid,
	"person_id" uuid,
	"told_to" text,
	"note" text,
	"stopped_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	CONSTRAINT "hold_stops_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "hold_stops_fields" CHECK ("hold_stops"."seq" > 0 and ("hold_stops"."job_work_id" is null) = ("hold_stops"."told_to" is null)),
	CONSTRAINT "hold_stops_texts" CHECK (("hold_stops"."told_to" is null or length("hold_stops"."told_to") between 2 and 120) and ("hold_stops"."note" is null or length("hold_stops"."note") <= 500))
);
--> statement-breakpoint
ALTER TABLE "hold_stops" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "hold_stops" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "hold_stops" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "hold_stops" ADD CONSTRAINT "hold_stops_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "hold_stops" ADD CONSTRAINT "hold_stops_wo_fk" FOREIGN KEY ("tenant_id","wo_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "hold_stops" ADD CONSTRAINT "hold_stops_job_work_fk" FOREIGN KEY ("tenant_id","job_work_id") REFERENCES "public"."job_work_orders"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "hold_stops" ADD CONSTRAINT "hold_stops_person_fk" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."floor_people"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "hold_stops_wo_fk_idx" ON "hold_stops" USING btree ("tenant_id","wo_id","seq");
--> statement-breakpoint
CREATE INDEX "hold_stops_job_work_fk_idx" ON "hold_stops" USING btree ("tenant_id","job_work_id");
--> statement-breakpoint
CREATE INDEX "hold_stops_person_fk_idx" ON "hold_stops" USING btree ("tenant_id","person_id");
--> statement-breakpoint
-- Why a run stopped by it is paused: one more reason of Master > Reasons > Downtime
INSERT INTO "reasons" ("tenant_id", "kind", "code", "label", "needs_note", "applies_to")
  SELECT t.id, 'downtime', 'ORDER_HOLD', 'Order on hold', false, '{}'::text[] FROM "tenants" t
  WHERE EXISTS (SELECT 1 FROM "reasons" r WHERE r.tenant_id = t.id AND r.kind = 'downtime') ON CONFLICT DO NOTHING;
