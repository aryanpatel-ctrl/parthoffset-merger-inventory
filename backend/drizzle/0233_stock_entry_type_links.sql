-- The documents that already move stock by one of ERPNext's Stock Entry purposes name their Stock Entry Type (0230;
-- package P4), so they read and link as ERPNext's Stock Entries of that purpose:
--   stock_transfers (a store → floor top-up, any move between places)  Material Transfer
--   job_work_challans (material sent to a job worker)                    Send to Subcontractor
--   production_receipts (a job's finished pieces received)               Manufacture
-- stock_entry_type_id on each, the standard type of its purpose by default (a trigger fills it on insert, making the
-- standard type when the tenant has none yet), never empty; a type of another purpose is refused.
CREATE FUNCTION "standard_stock_entry_type"(tenant uuid, want text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  found uuid;
  words text := CASE want
    WHEN 'material_issue' THEN 'Material Issue' WHEN 'material_receipt' THEN 'Material Receipt' WHEN 'material_transfer' THEN 'Material Transfer'
    WHEN 'material_transfer_for_manufacture' THEN 'Material Transfer for Manufacture' WHEN 'material_consumption_for_manufacture' THEN 'Material Consumption for Manufacture'
    WHEN 'manufacture' THEN 'Manufacture' WHEN 'repack' THEN 'Repack' WHEN 'send_to_subcontractor' THEN 'Send to Subcontractor' END;
BEGIN
  SELECT id INTO found FROM public.stock_entry_types WHERE tenant_id = tenant AND is_standard AND purpose = want;
  IF found IS NULL THEN
    -- A tenant made after 0230: its standard type made now (its name, or the name with "(standard)" when one of its own has it)
    INSERT INTO public.stock_entry_types (tenant_id, name, purpose, is_standard)
    VALUES (tenant, CASE WHEN EXISTS (SELECT 1 FROM public.stock_entry_types x WHERE x.tenant_id = tenant AND lower(x.name) = lower(words)) THEN words || ' (standard)' ELSE words END, want, true)
    ON CONFLICT DO NOTHING;
    SELECT id INTO found FROM public.stock_entry_types WHERE tenant_id = tenant AND is_standard AND purpose = want;
  END IF;
  RETURN found;
END
$$;
--> statement-breakpoint
CREATE FUNCTION "stock_entry_type_of_purpose"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  want text := TG_ARGV[0];
  has text;
BEGIN
  IF NEW.stock_entry_type_id IS NULL THEN
    NEW.stock_entry_type_id := public.standard_stock_entry_type(NEW.tenant_id, want);
  ELSE
    SELECT purpose INTO has FROM public.stock_entry_types WHERE tenant_id = NEW.tenant_id AND id = NEW.stock_entry_type_id;
    IF has IS DISTINCT FROM want THEN
      RAISE EXCEPTION 'A % takes a Stock Entry Type of purpose %, not %', TG_TABLE_NAME, want, coalesce(has, 'none') USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD COLUMN IF NOT EXISTS "stock_entry_type_id" uuid;
--> statement-breakpoint
ALTER TABLE "job_work_challans" ADD COLUMN IF NOT EXISTS "stock_entry_type_id" uuid;
--> statement-breakpoint
ALTER TABLE "production_receipts" ADD COLUMN IF NOT EXISTS "stock_entry_type_id" uuid;
--> statement-breakpoint
UPDATE "stock_transfers" SET "stock_entry_type_id" = standard_stock_entry_type(tenant_id, 'material_transfer') WHERE "stock_entry_type_id" IS NULL;
--> statement-breakpoint
UPDATE "job_work_challans" SET "stock_entry_type_id" = standard_stock_entry_type(tenant_id, 'send_to_subcontractor') WHERE "stock_entry_type_id" IS NULL;
--> statement-breakpoint
UPDATE "production_receipts" SET "stock_entry_type_id" = standard_stock_entry_type(tenant_id, 'manufacture') WHERE "stock_entry_type_id" IS NULL;
--> statement-breakpoint
ALTER TABLE "stock_transfers" ALTER COLUMN "stock_entry_type_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "job_work_challans" ALTER COLUMN "stock_entry_type_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "production_receipts" ALTER COLUMN "stock_entry_type_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_stock_entry_type_fk" FOREIGN KEY ("tenant_id","stock_entry_type_id") REFERENCES "public"."stock_entry_types"("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "job_work_challans" ADD CONSTRAINT "job_work_challans_stock_entry_type_fk" FOREIGN KEY ("tenant_id","stock_entry_type_id") REFERENCES "public"."stock_entry_types"("tenant_id","id");
--> statement-breakpoint
ALTER TABLE "production_receipts" ADD CONSTRAINT "production_receipts_stock_entry_type_fk" FOREIGN KEY ("tenant_id","stock_entry_type_id") REFERENCES "public"."stock_entry_types"("tenant_id","id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stock_transfers_stock_entry_type_id_fk_idx" ON "stock_transfers" USING btree ("tenant_id","stock_entry_type_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "job_work_challans_stock_entry_type_id_fk_idx" ON "job_work_challans" USING btree ("tenant_id","stock_entry_type_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "production_receipts_stock_entry_type_id_fk_idx" ON "production_receipts" USING btree ("tenant_id","stock_entry_type_id");
--> statement-breakpoint
CREATE TRIGGER "stock_transfers_stock_entry_type" BEFORE INSERT OR UPDATE OF "stock_entry_type_id" ON "stock_transfers" FOR EACH ROW EXECUTE FUNCTION "stock_entry_type_of_purpose"('material_transfer');
--> statement-breakpoint
CREATE TRIGGER "job_work_challans_stock_entry_type" BEFORE INSERT OR UPDATE OF "stock_entry_type_id" ON "job_work_challans" FOR EACH ROW EXECUTE FUNCTION "stock_entry_type_of_purpose"('send_to_subcontractor');
--> statement-breakpoint
CREATE TRIGGER "production_receipts_stock_entry_type" BEFORE INSERT OR UPDATE OF "stock_entry_type_id" ON "production_receipts" FOR EACH ROW EXECUTE FUNCTION "stock_entry_type_of_purpose"('manufacture');
