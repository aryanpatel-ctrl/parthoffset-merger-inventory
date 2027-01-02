-- The inventory gaps of the architecture PDFs (owner 2027-01-01: "fix all the things").
-- One save sent twice (the answer lost on the way) is done once: each save's key, kept with the save itself, and its answer
CREATE TABLE "request_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"key" text NOT NULL,
	"hash" text NOT NULL,
	"status_code" integer,
	"answer" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "request_keys_of" UNIQUE("tenant_id","key"),
	CONSTRAINT "request_keys_key" CHECK (length("request_keys"."key") between 8 and 100)
);
--> statement-breakpoint
ALTER TABLE "request_keys" ADD CONSTRAINT "request_keys_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "request_keys_created_idx" ON "request_keys" USING btree ("created_at");
--> statement-breakpoint
ALTER TABLE "request_keys" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "request_keys" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "request_keys" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- What was scanned and refused, and every label printed (again)
CREATE TABLE "scan_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"code" text NOT NULL,
	"place" text,
	"reason" text,
	"print_no" integer,
	"scanned_at" timestamp with time zone,
	"user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scan_records_kind" CHECK (("scan_records"."kind" = 'refused' and "scan_records"."reason" is not null and "scan_records"."print_no" is null) or ("scan_records"."kind" = 'label' and "scan_records"."print_no" >= 1))
);
--> statement-breakpoint
ALTER TABLE "scan_records" ADD CONSTRAINT "scan_records_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "scan_records" ADD CONSTRAINT "scan_records_user_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "scan_records_user_fk_idx" ON "scan_records" USING btree ("tenant_id","user_id");
--> statement-breakpoint
CREATE INDEX "scan_records_list" ON "scan_records" USING btree ("tenant_id","kind","created_at");
--> statement-breakpoint
CREATE INDEX "scan_records_code" ON "scan_records" USING btree ("tenant_id",lower("code"));
--> statement-breakpoint
ALTER TABLE "scan_records" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "scan_records" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "scan_records" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- How many pallets a rack holds (none: no limit said)
ALTER TABLE "store_racks" ADD COLUMN "max_pallets" integer;
--> statement-breakpoint
ALTER TABLE "store_racks" ADD CONSTRAINT "store_racks_max_pallets" CHECK ("store_racks"."max_pallets" is null or "store_racks"."max_pallets" between 1 and 100000);
--> statement-breakpoint
-- The floor map: every save is a new version, an older one is never changed
CREATE TABLE "floor_maps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"shapes" jsonb NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "floor_maps_of" UNIQUE("tenant_id","plant_id","version"),
	CONSTRAINT "floor_maps_shapes" CHECK (jsonb_typeof("floor_maps"."shapes") = 'array')
);
--> statement-breakpoint
ALTER TABLE "floor_maps" ADD CONSTRAINT "floor_maps_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "floor_maps" ADD CONSTRAINT "floor_maps_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "floor_maps_plant_fk_idx" ON "floor_maps" USING btree ("tenant_id","plant_id");
--> statement-breakpoint
ALTER TABLE "floor_maps" ADD CONSTRAINT "floor_maps_created_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "floor_maps_created_by_fk_idx" ON "floor_maps" USING btree ("tenant_id","created_by");
--> statement-breakpoint
ALTER TABLE "floor_maps" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "floor_maps" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "floor_maps" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- A transfer to another plant of the company (none: within the plant)
ALTER TABLE "stock_transfers" ADD COLUMN "to_plant_id" uuid;
--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_to_plant_fk" FOREIGN KEY ("tenant_id","to_plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "stock_transfers_to_plant_fk_idx" ON "stock_transfers" USING btree ("tenant_id","to_plant_id");
--> statement-breakpoint
-- Another paper used instead: its own sign-off before it is issued. What was taken before is as if signed
ALTER TABLE "mr_lines" ADD COLUMN "substitute_by" uuid;
--> statement-breakpoint
ALTER TABLE "mr_lines" ADD COLUMN "substitute_ok_by" uuid;
--> statement-breakpoint
ALTER TABLE "mr_lines" ADD COLUMN "substitute_ok_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "mr_lines" ADD COLUMN "substitute_note" text;
--> statement-breakpoint
ALTER TABLE "mr_lines" ADD CONSTRAINT "mr_lines_substitute_by_fk" FOREIGN KEY ("tenant_id","substitute_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "mr_lines_substitute_by_fk_idx" ON "mr_lines" USING btree ("tenant_id","substitute_by");
--> statement-breakpoint
ALTER TABLE "mr_lines" ADD CONSTRAINT "mr_lines_substitute_ok_by_fk" FOREIGN KEY ("tenant_id","substitute_ok_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "mr_lines_substitute_ok_by_fk_idx" ON "mr_lines" USING btree ("tenant_id","substitute_ok_by");
--> statement-breakpoint
UPDATE "mr_lines" SET "substitute_ok_at" = now(), "substitute_note" = 'Taken before the sign-off was asked' WHERE "alternative_of" IS NOT NULL;
--> statement-breakpoint
-- Who approves requisitions signs for another paper, until a role says otherwise
UPDATE "roles" SET "permissions" = array_append("permissions", 'materialRequisition_substitute') WHERE 'materialRequisition_approve' = ANY("permissions") AND NOT ('materialRequisition_substitute' = ANY("permissions"));
--> statement-breakpoint
-- A supplier's complaint: a CAPA about a purchase return, its cause and correction the supplier's
ALTER TABLE "capa_records" ADD COLUMN "supplier_id" uuid;
--> statement-breakpoint
ALTER TABLE "capa_records" ADD COLUMN "return_id" uuid;
--> statement-breakpoint
ALTER TABLE "capa_records" ADD CONSTRAINT "capa_records_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "capa_records_supplier_fk_idx" ON "capa_records" USING btree ("tenant_id","supplier_id");
--> statement-breakpoint
ALTER TABLE "capa_records" ADD CONSTRAINT "capa_records_return_fk" FOREIGN KEY ("tenant_id","return_id") REFERENCES "public"."purchase_returns"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "capa_records_return_fk_idx" ON "capa_records" USING btree ("tenant_id","return_id");
--> statement-breakpoint
-- An approval that waits too long is reminded
ALTER TABLE "scheduled_reminders" DROP CONSTRAINT "scheduled_reminders_kind";
--> statement-breakpoint
ALTER TABLE "scheduled_reminders" ADD CONSTRAINT "scheduled_reminders_kind" CHECK ("scheduled_reminders"."kind" in ('rfq_auto', 'po_hold', 'po_overdue', 'artwork', 'approval'));
