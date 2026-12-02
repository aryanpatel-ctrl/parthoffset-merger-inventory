-- Stock Entry Type, as ERPNext's master (ERPNext comparison 2026-12-01; package P4): a name and a purpose from ERPNext's
-- list. One standard type per purpose, named as ERPNext names it, is made for every company group (tenant) here, and by
-- the platform for a tenant made later (StockEntryTypesService.ensureStandard); a standard type keeps its name and purpose.
-- The documents that already move stock by a purpose name their type (0233): a stock transfer Material Transfer, a job
-- work challan Send to Subcontractor, a production receipt Manufacture.
-- Rights: stockEntryType_read to every role holding stock_read, stockEntryType_create and _update to every role holding
-- stock_update (who keeps the stock masters: reorder levels).
CREATE TABLE "stock_entry_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"purpose" text NOT NULL,
	"is_standard" boolean DEFAULT false NOT NULL,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_entry_types_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "stock_entry_types_name" CHECK ("name" = btrim("name") and length("name") between 1 and 140),
	CONSTRAINT "stock_entry_types_purpose" CHECK ("purpose" in ('material_issue', 'material_receipt', 'material_transfer', 'material_transfer_for_manufacture', 'material_consumption_for_manufacture', 'manufacture', 'repack', 'send_to_subcontractor')),
	CONSTRAINT "stock_entry_types_status" CHECK ("status" in (0, 1))
);
--> statement-breakpoint
ALTER TABLE "stock_entry_types" ADD CONSTRAINT "stock_entry_types_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "stock_entry_types_name_key" ON "stock_entry_types" USING btree ("tenant_id", lower("name"));
--> statement-breakpoint
-- One standard type per purpose
CREATE UNIQUE INDEX "stock_entry_types_standard" ON "stock_entry_types" USING btree ("tenant_id", "purpose") WHERE "is_standard";
--> statement-breakpoint
CREATE TRIGGER "stock_entry_types_updated_at" BEFORE UPDATE ON "stock_entry_types" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "stock_entry_types" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "stock_entry_types" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "stock_entry_types" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- The standard types, one per purpose, for every tenant (a name already taken by a type of the tenant's own: not made)
INSERT INTO "stock_entry_types" (tenant_id, name, purpose, is_standard)
SELECT t.id, p.name, p.purpose, true
FROM "tenants" t CROSS JOIN (VALUES
  ('Material Issue', 'material_issue'), ('Material Receipt', 'material_receipt'), ('Material Transfer', 'material_transfer'),
  ('Material Transfer for Manufacture', 'material_transfer_for_manufacture'), ('Material Consumption for Manufacture', 'material_consumption_for_manufacture'),
  ('Manufacture', 'manufacture'), ('Repack', 'repack'), ('Send to Subcontractor', 'send_to_subcontractor')
) AS p(name, purpose)
WHERE NOT EXISTS (SELECT 1 FROM "stock_entry_types" x WHERE x.tenant_id = t.id AND (lower(x.name) = lower(p.name) OR (x.is_standard AND x.purpose = p.purpose)));
--> statement-breakpoint
UPDATE "roles" r SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest(
    r."permissions"
    || CASE WHEN 'stock_read' = ANY (r."permissions") THEN ARRAY['stockEntryType_read'] ELSE '{}'::text[] END
    || CASE WHEN 'stock_update' = ANY (r."permissions") THEN ARRAY['stockEntryType_create', 'stockEntryType_update'] ELSE '{}'::text[] END
  ) AS p)
WHERE r."permissions" && ARRAY['stock_read', 'stock_update']::text[];
