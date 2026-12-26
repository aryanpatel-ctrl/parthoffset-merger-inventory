-- Stop job, finished goods in quarantine (owner 2026-12-26). A running work order stopped for good: why, and what was
-- scrapped with it. What is decided on returned or rejected finished goods: good again, rework, scrap
ALTER TABLE "work_orders" ADD COLUMN "stopped_at" timestamp with time zone, ADD COLUMN "stopped_by" uuid, ADD COLUMN "stop_reason_id" uuid, ADD COLUMN "stop_note" text, ADD COLUMN "stop_scrap" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_stopped" CHECK (("work_orders"."stopped_at" is null) = ("work_orders"."stop_reason_id" is null) and ("work_orders"."stopped_at" is not null or "work_orders"."stop_note" is null) and ("work_orders"."stop_note" is null or length("work_orders"."stop_note") <= 400));
--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_stop_reason_fk" FOREIGN KEY ("tenant_id","stop_reason_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "work_orders_stop_reason_fk_idx" ON "work_orders" USING btree ("tenant_id","stop_reason_id");
--> statement-breakpoint
CREATE TABLE "fg_decisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"storage_location_id" uuid NOT NULL,
	"batch" text NOT NULL,
	"good_qty" integer DEFAULT 0 NOT NULL,
	"rework_qty" integer DEFAULT 0 NOT NULL,
	"scrap_qty" integer DEFAULT 0 NOT NULL,
	"reason_id" uuid,
	"note" text,
	"rework_good" integer,
	"rework_scrap" integer,
	"rework_reason_id" uuid,
	"rework_note" text,
	"rework_at" timestamp with time zone,
	"material_doc_id" uuid,
	"rework_doc_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fg_decisions_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "fg_decisions_figures" CHECK ("fg_decisions"."good_qty" >= 0 and "fg_decisions"."rework_qty" >= 0 and "fg_decisions"."scrap_qty" >= 0 and "fg_decisions"."good_qty" + "fg_decisions"."rework_qty" + "fg_decisions"."scrap_qty" > 0 and ("fg_decisions"."scrap_qty" = 0 or "fg_decisions"."reason_id" is not null)),
	CONSTRAINT "fg_decisions_rework" CHECK (("fg_decisions"."rework_good" is null) = ("fg_decisions"."rework_scrap" is null) and ("fg_decisions"."rework_good" is null) = ("fg_decisions"."rework_at" is null)
		and ("fg_decisions"."rework_good" is null or ("fg_decisions"."rework_good" >= 0 and "fg_decisions"."rework_scrap" >= 0 and "fg_decisions"."rework_qty" > 0 and "fg_decisions"."rework_good" + "fg_decisions"."rework_scrap" = "fg_decisions"."rework_qty"))
		and (coalesce("fg_decisions"."rework_scrap", 0) = 0 or "fg_decisions"."rework_reason_id" is not null)),
	CONSTRAINT "fg_decisions_texts" CHECK (("fg_decisions"."note" is null or length("fg_decisions"."note") <= 500) and ("fg_decisions"."rework_note" is null or length("fg_decisions"."rework_note") <= 500))
);
--> statement-breakpoint
ALTER TABLE "fg_decisions" ADD CONSTRAINT "fg_decisions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "fg_decisions" ADD CONSTRAINT "fg_decisions_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "fg_decisions" ADD CONSTRAINT "fg_decisions_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "fg_decisions" ADD CONSTRAINT "fg_decisions_order_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."orders_received"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "fg_decisions" ADD CONSTRAINT "fg_decisions_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "fg_decisions" ADD CONSTRAINT "fg_decisions_place_fk" FOREIGN KEY ("tenant_id","storage_location_id") REFERENCES "public"."storage_locations"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "fg_decisions" ADD CONSTRAINT "fg_decisions_reason_fk" FOREIGN KEY ("tenant_id","reason_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "fg_decisions" ADD CONSTRAINT "fg_decisions_rework_reason_fk" FOREIGN KEY ("tenant_id","rework_reason_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "fg_decisions" ADD CONSTRAINT "fg_decisions_material_doc_fk" FOREIGN KEY ("tenant_id","material_doc_id") REFERENCES "public"."material_documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "fg_decisions" ADD CONSTRAINT "fg_decisions_rework_doc_fk" FOREIGN KEY ("tenant_id","rework_doc_id") REFERENCES "public"."material_documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "fg_decisions_plant_fk_idx" ON "fg_decisions" USING btree ("tenant_id","plant_id");
--> statement-breakpoint
CREATE INDEX "fg_decisions_order_fk_idx" ON "fg_decisions" USING btree ("tenant_id","order_id");
--> statement-breakpoint
CREATE INDEX "fg_decisions_item_fk_idx" ON "fg_decisions" USING btree ("tenant_id","item_id");
--> statement-breakpoint
CREATE INDEX "fg_decisions_place_fk_idx" ON "fg_decisions" USING btree ("tenant_id","storage_location_id");
--> statement-breakpoint
CREATE INDEX "fg_decisions_reason_fk_idx" ON "fg_decisions" USING btree ("tenant_id","reason_id");
--> statement-breakpoint
CREATE INDEX "fg_decisions_rework_reason_fk_idx" ON "fg_decisions" USING btree ("tenant_id","rework_reason_id");
--> statement-breakpoint
CREATE INDEX "fg_decisions_material_doc_fk_idx" ON "fg_decisions" USING btree ("tenant_id","material_doc_id");
--> statement-breakpoint
CREATE INDEX "fg_decisions_rework_doc_fk_idx" ON "fg_decisions" USING btree ("tenant_id","rework_doc_id");
--> statement-breakpoint
ALTER TABLE "fg_decisions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "fg_decisions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "fg_decisions" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- Why a job is stopped: its own kind of reason
DO $$ DECLARE def text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint WHERE conname = 'reasons_kind' AND conrelid = 'public.reasons'::regclass;
  IF def IS NULL OR position('''job_stop''' in def) > 0 THEN RETURN; END IF;
  def := replace(def, 'ARRAY[', 'ARRAY[''job_stop''::text, ');
  EXECUTE 'ALTER TABLE "reasons" DROP CONSTRAINT "reasons_kind"';
  EXECUTE 'ALTER TABLE "reasons" ADD CONSTRAINT "reasons_kind" ' || def;
END $$;
--> statement-breakpoint
INSERT INTO "reasons" ("tenant_id", "kind", "code", "label", "needs_note")
SELECT t."tenant_id", v.kind, v.code, v.label, v.note
FROM (SELECT DISTINCT "tenant_id" FROM "reasons") t
CROSS JOIN (VALUES ('job_stop', 'CUSTOMER_CANCELLED', 'Customer cancelled the order', false), ('job_stop', 'DESIGN_CHANGED', 'Design or order changed', false),
  ('job_stop', 'QUALITY', 'Quality problem, made again', true), ('job_stop', 'OTHER', 'Other', true)) AS v(kind, code, label, note)
ON CONFLICT ("tenant_id", "kind", "code") DO NOTHING;
--> statement-breakpoint
-- The Finished Goods Decision's statuses
INSERT INTO "meta"."doc_type_statuses" (doc_type, status) VALUES ('FGM', 'rework'), ('FGM', 'done'), ('FGM', 'cancelled') ON CONFLICT DO NOTHING;
