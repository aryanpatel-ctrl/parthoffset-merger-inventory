-- CAPA (the architecture flow, in-process QC: a QC failure has its corrective and preventive action record): raised by a
-- button from a QC decision on rejected sheets or on its own; open until both actions and how it was checked are written
CREATE TABLE "capa_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"capa_no" integer NOT NULL,
	"wo_id" uuid,
	"seq" integer,
	"decision_id" uuid,
	"problem" text NOT NULL,
	"root_cause" text,
	"corrective" text,
	"preventive" text,
	"owner_id" uuid,
	"due_date" date,
	"status" text DEFAULT 'open' NOT NULL,
	"close_note" text,
	"closed_at" timestamp with time zone,
	"closed_by" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capa_records_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "capa_records_no" UNIQUE("tenant_id","capa_no"),
	CONSTRAINT "capa_records_status" CHECK ("capa_records"."status" in ('open', 'done', 'cancelled') and ("capa_records"."status" = 'open') = ("capa_records"."closed_at" is null)),
	CONSTRAINT "capa_records_done" CHECK ("capa_records"."status" <> 'done' or ("capa_records"."corrective" is not null and "capa_records"."preventive" is not null and "capa_records"."close_note" is not null)),
	CONSTRAINT "capa_records_texts" CHECK (length(btrim("capa_records"."problem")) between 1 and 1000 and coalesce(length("capa_records"."root_cause"), 0) <= 1000 and coalesce(length("capa_records"."corrective"), 0) <= 1000 and coalesce(length("capa_records"."preventive"), 0) <= 1000 and coalesce(length("capa_records"."close_note"), 0) <= 1000)
);
--> statement-breakpoint
ALTER TABLE "capa_records" ADD CONSTRAINT "capa_records_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "capa_records" ADD CONSTRAINT "capa_records_wo_fk" FOREIGN KEY ("tenant_id","wo_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "capa_records" ADD CONSTRAINT "capa_records_decision_fk" FOREIGN KEY ("tenant_id","decision_id") REFERENCES "public"."work_order_qc_decisions"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "capa_records" ADD CONSTRAINT "capa_records_owner_fk" FOREIGN KEY ("tenant_id","owner_id") REFERENCES "public"."floor_people"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "capa_records_wo_fk_idx" ON "capa_records" USING btree ("tenant_id","wo_id");
--> statement-breakpoint
CREATE INDEX "capa_records_decision_fk_idx" ON "capa_records" USING btree ("tenant_id","decision_id");
--> statement-breakpoint
CREATE INDEX "capa_records_owner_fk_idx" ON "capa_records" USING btree ("tenant_id","owner_id");
--> statement-breakpoint
ALTER TABLE "capa_records" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "capa_records" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "capa_records" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
