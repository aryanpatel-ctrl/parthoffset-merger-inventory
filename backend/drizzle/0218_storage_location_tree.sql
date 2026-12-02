-- Racks and bins inside a store (ERPNext comparison 2026-12-01, item 14; ERPNext: the Warehouse tree, is_group, and
-- "a group node can't be selected in transactions"). A plant's storage locations were a flat list. Now:
--   1. storage_locations.parent_id and is_group: a location may be a group (Main store) holding racks, a rack a group
--      holding bins, at any depth. A location sits under a group of the same plant (the foreign key carries the plant)
--      and of the same kind (a store's racks and bins are store places: what stock in them may be used for follows
--      the kind, as before). Never under itself or one of its own racks and bins (a trigger walks up; the service says
--      it first). A plant's work in process and a job worker's place are made by the platform and are never groups
--   2. Stock is kept only in the lowest level: a group takes no posting (a trigger on stock_movements, as the stock
--      ledger service refuses it first) and is never the place a document or a storage policy names (a trigger on
--      every such column). A location with stock movements stays a place stock is kept in (ERPNext: a warehouse with
--      transactions can't be converted to a group): to rack an existing store, add a group and move the store under it.
--      A group with racks or bins under it stays a group, keeps its kind and goes inactive only after them
--   3. storage_location_subtree(ids): a location and everything under it, so a report or a count asked for a group
--      takes its racks and bins
-- Every existing location stays where it is, a place stock is kept in (is_group false, no parent): nothing changes today.

-- 1. The tree
ALTER TABLE "storage_locations" ADD COLUMN "parent_id" uuid;
--> statement-breakpoint
ALTER TABLE "storage_locations" ADD COLUMN "is_group" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "storage_locations" ADD CONSTRAINT "storage_locations_tenant_plant_id" UNIQUE("tenant_id","plant_id","id");
--> statement-breakpoint
-- The parent of the same company and plant (a null parent: a top-level location)
ALTER TABLE "storage_locations" ADD CONSTRAINT "storage_locations_parent_fk" FOREIGN KEY ("tenant_id","plant_id","parent_id") REFERENCES "public"."storage_locations"("tenant_id","plant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "storage_locations_parent_id_fk_idx" ON "storage_locations" USING btree ("tenant_id","plant_id","parent_id");
--> statement-breakpoint
ALTER TABLE "storage_locations" ADD CONSTRAINT "storage_locations_parent_not_self" CHECK ("storage_locations"."parent_id" is null or "storage_locations"."parent_id" <> "storage_locations"."id");
--> statement-breakpoint
ALTER TABLE "storage_locations" ADD CONSTRAINT "storage_locations_group_kind" CHECK (not "storage_locations"."is_group" or "storage_locations"."kind" not in ('wip', 'vendor'));
--> statement-breakpoint
CREATE FUNCTION "storage_locations_tree"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  p record;
  at uuid;
  hops integer := 0;
BEGIN
  IF NEW."parent_id" IS NOT NULL AND (TG_OP = 'INSERT' OR NEW."parent_id" IS DISTINCT FROM OLD."parent_id" OR NEW."kind" IS DISTINCT FROM OLD."kind" OR NEW."status" IS DISTINCT FROM OLD."status") THEN
    -- One move at a time in a plant, so two moves can't close a loop between them
    PERFORM pg_advisory_xact_lock(hashtext('storage_locations_tree:' || NEW."plant_id"::text));
    SELECT l.id, l."name", l."kind", l."is_group", l."status" INTO p FROM "public"."storage_locations" l WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW."parent_id";
    -- (a parent not there, or at another plant: the foreign key says so)
    IF FOUND THEN
      IF NOT p."is_group" THEN
        RAISE EXCEPTION 'Parent Warehouse % is not a group: only a group warehouse has child warehouses', p."name" USING ERRCODE = 'check_violation', TABLE = 'storage_locations', COLUMN = 'parent_id';
      END IF;
      IF p."kind" <> NEW."kind" THEN
        RAISE EXCEPTION 'The child warehouses of % are of Warehouse Type %: % is %', p."name", p."kind", NEW."name", NEW."kind" USING ERRCODE = 'check_violation', TABLE = 'storage_locations', COLUMN = 'kind';
      END IF;
      IF NEW."status" = 1 AND p."status" <> 1 THEN
        RAISE EXCEPTION 'Parent Warehouse % is disabled: an active warehouse can''t be under it', p."name" USING ERRCODE = 'check_violation', TABLE = 'storage_locations', COLUMN = 'status';
      END IF;
    END IF;
    at := NEW."parent_id";
    WHILE at IS NOT NULL LOOP
      IF at = NEW.id THEN
        RAISE EXCEPTION '% can''t be its own parent, or a child of one of its own child warehouses', NEW."name" USING ERRCODE = 'check_violation', TABLE = 'storage_locations', COLUMN = 'parent_id';
      END IF;
      hops := hops + 1;
      IF hops > 50 THEN
        RAISE EXCEPTION 'Warehouses go at most 50 levels deep' USING ERRCODE = 'check_violation', TABLE = 'storage_locations', COLUMN = 'parent_id';
      END IF;
      SELECT l."parent_id" INTO at FROM "public"."storage_locations" l WHERE l.tenant_id = NEW.tenant_id AND l.id = at;
    END LOOP;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW."is_group" AND NOT OLD."is_group"
      AND EXISTS (SELECT 1 FROM "public"."stock_movements" m WHERE m.tenant_id = NEW.tenant_id AND m.storage_location_id = NEW.id) THEN
      RAISE EXCEPTION '% has stock transactions: a warehouse with existing transactions can''t be converted to a group', NEW."name" USING ERRCODE = 'check_violation', TABLE = 'storage_locations', COLUMN = 'is_group';
    END IF;
    IF OLD."is_group" AND (NOT NEW."is_group" OR NEW."kind" <> OLD."kind")
      AND EXISTS (SELECT 1 FROM "public"."storage_locations" c WHERE c.tenant_id = NEW.tenant_id AND c."parent_id" = NEW.id) THEN
      RAISE EXCEPTION '% has child warehouses: a warehouse with child nodes can''t be converted to a ledger or change its Warehouse Type', NEW."name" USING ERRCODE = 'check_violation', TABLE = 'storage_locations', COLUMN = 'is_group';
    END IF;
    IF OLD."is_group" AND NEW."status" <> 1 AND OLD."status" = 1
      AND EXISTS (SELECT 1 FROM "public"."storage_locations" c WHERE c.tenant_id = NEW.tenant_id AND c."parent_id" = NEW.id AND c."status" = 1) THEN
      RAISE EXCEPTION '% has active child warehouses: disable them first', NEW."name" USING ERRCODE = 'check_violation', TABLE = 'storage_locations', COLUMN = 'status';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "storage_locations_tree" BEFORE INSERT OR UPDATE OF "parent_id", "is_group", "kind", "status" ON "storage_locations" FOR EACH ROW EXECUTE FUNCTION "storage_locations_tree"();
--> statement-breakpoint

-- 2. Stock only in the lowest level. The columns named (a location id, or a list of them) must not name a group, when
-- the row is written or the column changed (an old row keeps what it had)
CREATE FUNCTION "storage_location_leaf"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  col text;
  ids uuid[];
  old_ids uuid[];
  found text;
BEGIN
  FOREACH col IN ARRAY TG_ARGV LOOP
    -- A single id or an array of them, as an array
    EXECUTE format('SELECT array_remove(array[]::uuid[] || ($1).%I, NULL)', col) USING NEW INTO ids;
    IF TG_OP = 'UPDATE' AND cardinality(ids) > 0 THEN
      EXECUTE format('SELECT array_remove(array[]::uuid[] || ($1).%I, NULL)', col) USING OLD INTO old_ids;
      SELECT array(SELECT x FROM unnest(ids) x WHERE NOT (x = ANY (coalesce(old_ids, '{}')))) INTO ids;
    END IF;
    CONTINUE WHEN ids IS NULL OR cardinality(ids) = 0;
    SELECT l."name" INTO found FROM public.storage_locations l WHERE l.tenant_id = NEW.tenant_id AND l.id = ANY (ids) AND l."is_group" LIMIT 1;
    IF found IS NOT NULL THEN
      RAISE EXCEPTION '%.%: % is a group warehouse: group warehouses can''t be used in transactions', TG_TABLE_NAME, col, found
        USING ERRCODE = 'check_violation', TABLE = TG_TABLE_NAME, COLUMN = col;
    END IF;
  END LOOP;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "storage_location_leaf"() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "stock_movements_location_leaf" BEFORE INSERT ON "stock_movements" FOR EACH ROW EXECUTE FUNCTION "storage_location_leaf"('storage_location_id');
--> statement-breakpoint
CREATE TRIGGER "grns_location_leaf" BEFORE INSERT OR UPDATE OF "storage_location_id" ON "grns" FOR EACH ROW EXECUTE FUNCTION "storage_location_leaf"('storage_location_id');
--> statement-breakpoint
CREATE TRIGGER "grn_inspections_location_leaf" BEFORE INSERT OR UPDATE OF "reject_location_id" ON "grn_inspections" FOR EACH ROW EXECUTE FUNCTION "storage_location_leaf"('reject_location_id');
--> statement-breakpoint
CREATE TRIGGER "job_work_challan_lines_location_leaf" BEFORE INSERT OR UPDATE OF "store_location_id" ON "job_work_challan_lines" FOR EACH ROW EXECUTE FUNCTION "storage_location_leaf"('store_location_id');
--> statement-breakpoint
CREATE TRIGGER "material_issue_lines_location_leaf" BEFORE INSERT OR UPDATE OF "storage_location_id" ON "material_issue_lines" FOR EACH ROW EXECUTE FUNCTION "storage_location_leaf"('storage_location_id');
--> statement-breakpoint
CREATE TRIGGER "material_issue_lots_location_leaf" BEFORE INSERT OR UPDATE OF "storage_location_id", "wip_location_id" ON "material_issue_lots" FOR EACH ROW EXECUTE FUNCTION "storage_location_leaf"('storage_location_id', 'wip_location_id');
--> statement-breakpoint
CREATE TRIGGER "material_storage_policies_location_leaf" BEFORE INSERT OR UPDATE OF "receiving_location_id", "issue_location_id", "replenish_from_location_id", "allowed_location_ids" ON "material_storage_policies" FOR EACH ROW EXECUTE FUNCTION "storage_location_leaf"('receiving_location_id', 'issue_location_id', 'replenish_from_location_id', 'allowed_location_ids');
--> statement-breakpoint
CREATE TRIGGER "purchase_return_lines_location_leaf" BEFORE INSERT OR UPDATE OF "keep_location_id", "blocked_location_id" ON "purchase_return_lines" FOR EACH ROW EXECUTE FUNCTION "storage_location_leaf"('keep_location_id', 'blocked_location_id');
--> statement-breakpoint
CREATE TRIGGER "stock_adjustment_lines_location_leaf" BEFORE INSERT OR UPDATE OF "storage_location_id" ON "stock_adjustment_lines" FOR EACH ROW EXECUTE FUNCTION "storage_location_leaf"('storage_location_id');
--> statement-breakpoint
CREATE TRIGGER "stock_count_lines_location_leaf" BEFORE INSERT OR UPDATE OF "storage_location_id" ON "stock_count_lines" FOR EACH ROW EXECUTE FUNCTION "storage_location_leaf"('storage_location_id');
--> statement-breakpoint
CREATE TRIGGER "stock_transfer_lines_location_leaf" BEFORE INSERT OR UPDATE OF "storage_location_id" ON "stock_transfer_lines" FOR EACH ROW EXECUTE FUNCTION "storage_location_leaf"('storage_location_id');
--> statement-breakpoint
CREATE TRIGGER "stock_transfers_location_leaf" BEFORE INSERT OR UPDATE OF "from_location_id", "to_location_id" ON "stock_transfers" FOR EACH ROW EXECUTE FUNCTION "storage_location_leaf"('from_location_id', 'to_location_id');
--> statement-breakpoint
CREATE TRIGGER "mr_line_lots_location_leaf" BEFORE INSERT OR UPDATE OF "storage_location_id" ON "mr_line_lots" FOR EACH ROW EXECUTE FUNCTION "storage_location_leaf"('storage_location_id');
--> statement-breakpoint
CREATE TRIGGER "fg_moves_location_leaf" BEFORE INSERT OR UPDATE OF "storage_location_id" ON "fg_moves" FOR EACH ROW EXECUTE FUNCTION "storage_location_leaf"('storage_location_id');
--> statement-breakpoint

-- 3. A location and everything under it (the company's own rows: row level security applies)
CREATE FUNCTION "storage_location_subtree"(roots uuid[]) RETURNS SETOF uuid LANGUAGE sql STABLE AS $$
  WITH RECURSIVE t(id) AS (
    SELECT l.id FROM "public"."storage_locations" l WHERE l.id = ANY (roots)
    UNION
    SELECT c.id FROM "public"."storage_locations" c JOIN t ON c."parent_id" = t.id
  )
  SELECT id FROM t
$$;
