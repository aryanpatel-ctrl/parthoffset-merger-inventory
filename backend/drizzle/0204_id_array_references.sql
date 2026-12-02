-- Ids kept in arrays are checked by the database like a foreign key (ERPNext comparison 2026-12-01, item 5): each id an
-- array column holds must be a row of its table, of the same company (and, for a Process Options list, of its kind),
-- when the row is written or the array changed. The arrays stay (each is a small set chosen on one form: an
-- ArtWork's NVZ areas, a step's tools and crew, a policy's allowed locations, an option's categories, a SOB's emboss
-- types, a count's locations, the Operation Cards a receipt or a close cancelled …). Masters are never deleted (they
-- go inactive), so the check is on the writing side, as ERPNext's link validation is. A refused id says which column
-- and which id (error 23503, foreign key violation). Every array was checked on dev first: none held an unknown id.
CREATE OR REPLACE FUNCTION "ids_exist"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  col text := TG_ARGV[0];
  -- uuid[] or jsonb (an array of ids as text)
  shape text := TG_ARGV[1];
  ref text := TG_ARGV[2];
  -- Process Options: the kind the ids must be of ('' none)
  of_kind text := coalesce(TG_ARGV[3], '');
  ids uuid[];
  old_ids uuid[];
  missing uuid;
BEGIN
  IF shape = 'jsonb' THEN
    EXECUTE format('SELECT array(SELECT jsonb_array_elements_text(coalesce(($1).%I, ''[]''::jsonb)))::uuid[]', col) USING NEW INTO ids;
  ELSE
    EXECUTE format('SELECT ($1).%I', col) USING NEW INTO ids;
  END IF;
  IF ids IS NULL OR cardinality(ids) = 0 THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF shape = 'jsonb' THEN
      EXECUTE format('SELECT array(SELECT jsonb_array_elements_text(coalesce(($1).%I, ''[]''::jsonb)))::uuid[]', col) USING OLD INTO old_ids;
    ELSE
      EXECUTE format('SELECT ($1).%I', col) USING OLD INTO old_ids;
    END IF;
    -- Only the ids it adds (an old row written before the check keeps what it had)
    SELECT array(SELECT x FROM unnest(ids) x WHERE NOT (x = ANY (coalesce(old_ids, '{}')))) INTO ids;
    IF cardinality(ids) = 0 THEN RETURN NEW; END IF;
  END IF;
  EXECUTE format('SELECT x FROM unnest($1) x WHERE NOT EXISTS (SELECT 1 FROM public.%I r WHERE r.tenant_id = $2 AND r.id = x%s) LIMIT 1',
    ref, CASE WHEN of_kind = '' THEN '' ELSE ' AND r.kind = $3' END) USING ids, NEW.tenant_id, of_kind INTO missing;
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION '%.%: % is not a row of % of this company', TG_TABLE_NAME, col, missing,
      ref || CASE WHEN of_kind = '' THEN '' ELSE ' (kind ' || of_kind || ')' END
      USING ERRCODE = 'foreign_key_violation', TABLE = TG_TABLE_NAME, COLUMN = col;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "ids_exist"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "artworks_nvz_ids_exist" BEFORE INSERT OR UPDATE OF "nvz_ids" ON "artworks" FOR EACH ROW EXECUTE FUNCTION "ids_exist"('nvz_ids', 'uuid[]', 'process_options', 'nvz');
--> statement-breakpoint
CREATE TRIGGER "sales_order_bookings_emboss_type_ids_exist" BEFORE INSERT OR UPDATE OF "emboss_type_ids" ON "sales_order_bookings" FOR EACH ROW EXECUTE FUNCTION "ids_exist"('emboss_type_ids', 'uuid[]', 'process_options', 'emboss_type');
--> statement-breakpoint
CREATE TRIGGER "process_options_category_ids_exist" BEFORE INSERT OR UPDATE OF "category_ids" ON "process_options" FOR EACH ROW EXECUTE FUNCTION "ids_exist"('category_ids', 'uuid[]', 'categories');
--> statement-breakpoint
CREATE TRIGGER "qc_check_lists_category_ids_exist" BEFORE INSERT OR UPDATE OF "category_ids" ON "qc_check_lists" FOR EACH ROW EXECUTE FUNCTION "ids_exist"('category_ids', 'jsonb', 'categories');
--> statement-breakpoint
CREATE TRIGGER "job_card_plan_steps_tool_ids_exist" BEFORE INSERT OR UPDATE OF "tool_ids" ON "job_card_plan_steps" FOR EACH ROW EXECUTE FUNCTION "ids_exist"('tool_ids', 'uuid[]', 'tools');
--> statement-breakpoint
CREATE TRIGGER "operation_cards_tool_ids_exist" BEFORE INSERT OR UPDATE OF "tool_ids" ON "operation_cards" FOR EACH ROW EXECUTE FUNCTION "ids_exist"('tool_ids', 'uuid[]', 'tools');
--> statement-breakpoint
CREATE TRIGGER "operation_card_rows_crew_ids_exist" BEFORE INSERT OR UPDATE OF "crew_ids" ON "operation_card_rows" FOR EACH ROW EXECUTE FUNCTION "ids_exist"('crew_ids', 'uuid[]', 'floor_people');
--> statement-breakpoint
CREATE TRIGGER "material_storage_policies_allowed_location_ids_exist" BEFORE INSERT OR UPDATE OF "allowed_location_ids" ON "material_storage_policies" FOR EACH ROW EXECUTE FUNCTION "ids_exist"('allowed_location_ids', 'uuid[]', 'storage_locations');
--> statement-breakpoint
CREATE TRIGGER "stock_counts_location_ids_exist" BEFORE INSERT OR UPDATE OF "location_ids" ON "stock_counts" FOR EACH ROW EXECUTE FUNCTION "ids_exist"('location_ids', 'uuid[]', 'storage_locations');
--> statement-breakpoint
CREATE TRIGGER "production_receipts_cancelled_opc_ids_exist" BEFORE INSERT OR UPDATE OF "cancelled_opc_ids" ON "production_receipts" FOR EACH ROW EXECUTE FUNCTION "ids_exist"('cancelled_opc_ids', 'uuid[]', 'operation_cards');
--> statement-breakpoint
CREATE TRIGGER "production_receipts_completed_opc_ids_exist" BEFORE INSERT OR UPDATE OF "completed_opc_ids" ON "production_receipts" FOR EACH ROW EXECUTE FUNCTION "ids_exist"('completed_opc_ids', 'uuid[]', 'operation_cards');
--> statement-breakpoint
CREATE TRIGGER "job_card_closures_freed_mr_ids_exist" BEFORE INSERT OR UPDATE OF "freed_mr_ids" ON "job_card_closures" FOR EACH ROW EXECUTE FUNCTION "ids_exist"('freed_mr_ids', 'jsonb', 'material_requisitions');
--> statement-breakpoint
CREATE TRIGGER "job_card_closures_cancelled_opc_ids_exist" BEFORE INSERT OR UPDATE OF "cancelled_opc_ids" ON "job_card_closures" FOR EACH ROW EXECUTE FUNCTION "ids_exist"('cancelled_opc_ids', 'jsonb', 'operation_cards');
--> statement-breakpoint
CREATE TRIGGER "job_hold_releases_mr_ids_exist" BEFORE INSERT OR UPDATE OF "mr_ids" ON "job_hold_releases" FOR EACH ROW EXECUTE FUNCTION "ids_exist"('mr_ids', 'jsonb', 'material_requisitions');
--> statement-breakpoint
CREATE TRIGGER "job_product_stops_cancelled_opc_ids_exist" BEFORE INSERT OR UPDATE OF "cancelled_opc_ids" ON "job_product_stops" FOR EACH ROW EXECUTE FUNCTION "ids_exist"('cancelled_opc_ids', 'jsonb', 'operation_cards');
--> statement-breakpoint
CREATE TRIGGER "job_reprints_reopened_opc_ids_exist" BEFORE INSERT OR UPDATE OF "reopened_opc_ids" ON "job_reprints" FOR EACH ROW EXECUTE FUNCTION "ids_exist"('reopened_opc_ids', 'jsonb', 'operation_cards');
