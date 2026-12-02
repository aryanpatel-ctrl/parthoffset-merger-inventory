-- Progress stored on the server like ERPNext's (report 2026-12-01 item 19; owner 2026-12-01: the same as ERPNext): the
-- per_* figures kept by the documents that move them (ERPNext status_updater), numeric(9,3), 0 to 100.
--  - material_requisitions: per_ordered (ERPNext Material Request per_ordered: on POs or received), per_received, and
--    per_issued for our issue step, over its approved lines, each line up to what it asks (less what re-order MRs ask
--    again). Its status word (Pending, Partially Ordered, Ordered, Partially Received, Received, Issued …) is worked
--    out from its status and these, as ERPNext's set_status (stock/domain/mr-status-word.ts); nothing else is stored.
--  - purchase_orders: per_received (ERPNext Purchase Order per_received): min(received, ordered) / ordered over its
--    lines not cancelled, in stock units; kept by a trigger on po_lines in the same statement.
--  - progress_queue: the MRs, Orders and Customer POs to work out again. Triggers queue them whenever a row their
--    progress is read from changes; the app works them out at the end of the same transaction (core/progress) and takes
--    them off. The transaction-local setting app.progress_queued tells the app there is something to do.
--   Backfill: every MR's and PO's figures as they stand (incoming moved to another job's line, rare, is corrected by the
--   daily check, which also works out anything queued outside the app).
ALTER TABLE "material_requisitions" ADD COLUMN "per_ordered" numeric(9, 3) DEFAULT '0' NOT NULL;
--> statement-breakpoint
ALTER TABLE "material_requisitions" ADD COLUMN "per_received" numeric(9, 3) DEFAULT '0' NOT NULL;
--> statement-breakpoint
ALTER TABLE "material_requisitions" ADD COLUMN "per_issued" numeric(9, 3) DEFAULT '0' NOT NULL;
--> statement-breakpoint
WITH l AS (
  SELECT ml.mr_id, ml.id, ml.decision, ml.issued_qty,
    greatest(0, coalesce(ml.approved_qty, ml.quantity) - coalesce((
      SELECT sum(CASE WHEN c.decision = 'approved' THEN coalesce(c.approved_qty, c.quantity) ELSE c.quantity END)
      FROM mr_lines c JOIN material_requisitions cm ON cm.id = c.mr_id JOIN documents cd ON cd.id = cm.id
      WHERE c.parent_line_id = ml.id AND cm.mr_type = 'reorder' AND cd.status NOT IN ('cancelled', 'rejected') AND c.decision <> 'rejected'), 0)) AS asked,
    coalesce((SELECT sum(p.received_stock) FROM po_lines p JOIN documents pd ON pd.id = p.po_id
      WHERE p.mr_line_id = ml.id AND pd.status <> 'cancelled' AND p.status <> 'cancelled'), 0) AS received,
    coalesce((SELECT sum(greatest(0, p.quantity_stock - p.received_stock - p.closed_short_stock)) FROM po_lines p JOIN documents pd ON pd.id = p.po_id
      WHERE p.mr_line_id = ml.id AND pd.status IN ('draft', 'pending_approval', 'approved', 'sent', 'partially_received') AND p.status NOT IN ('cancelled', 'closed_short')), 0) AS on_order
  FROM mr_lines ml
), m AS (
  SELECT r.id,
    count(l.id) FILTER (WHERE l.decision = 'approved') AS approved,
    sum(l.asked) FILTER (WHERE l.decision = 'approved') AS asked,
    sum(least(l.received, l.asked)) FILTER (WHERE l.decision = 'approved') AS received,
    sum(least(l.received + l.on_order, l.asked)) FILTER (WHERE l.decision = 'approved') AS ordered,
    sum(least(l.issued_qty, l.asked)) FILTER (WHERE l.decision = 'approved') AS issued
  FROM material_requisitions r LEFT JOIN l ON l.mr_id = r.id
  GROUP BY r.id
)
UPDATE "material_requisitions" r SET
  "per_ordered" = CASE WHEN m.approved = 0 THEN 0 WHEN m.asked > 0 THEN least(100, round(100 * m.ordered / m.asked, 3)) ELSE 100 END,
  "per_received" = CASE WHEN m.approved = 0 THEN 0 WHEN m.asked > 0 THEN least(100, round(100 * m.received / m.asked, 3)) ELSE 100 END,
  "per_issued" = CASE WHEN m.approved = 0 THEN 0 WHEN m.asked > 0 THEN least(100, round(100 * m.issued / m.asked, 3)) ELSE 100 END
FROM m WHERE m.id = r.id AND m.approved > 0;
--> statement-breakpoint
ALTER TABLE "material_requisitions" ADD CONSTRAINT "material_requisitions_progress" CHECK ("per_ordered" BETWEEN 0 AND 100 AND "per_received" BETWEEN 0 AND 100 AND "per_issued" BETWEEN 0 AND 100);
--> statement-breakpoint

-- A PO's per_received (ERPNext Purchase Order per_received), kept by its lines' writes
ALTER TABLE "purchase_orders" ADD COLUMN "per_received" numeric(9, 3) DEFAULT '0' NOT NULL;
--> statement-breakpoint
CREATE FUNCTION "po_per_received"(po uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT coalesce(least(100, round(100 * sum(least(l.received_stock, l.quantity_stock)) / nullif(sum(l.quantity_stock), 0), 3)), 0)
  FROM "public"."po_lines" l WHERE l.po_id = po AND l.status <> 'cancelled'
$$;
--> statement-breakpoint
UPDATE "purchase_orders" p SET "per_received" = po_per_received(p.id) WHERE po_per_received(p.id) <> 0;
--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_per_received" CHECK ("per_received" BETWEEN 0 AND 100);
--> statement-breakpoint
CREATE FUNCTION "po_lines_per_received"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE po uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN po := OLD.po_id; ELSE po := NEW.po_id; END IF;
  UPDATE "public"."purchase_orders" p SET per_received = po_per_received(p.id) WHERE p.id = po AND p.per_received IS DISTINCT FROM po_per_received(p.id);
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "po_lines_per_received" AFTER INSERT OR DELETE OR UPDATE OF "quantity_stock", "received_stock", "status" ON "po_lines"
  FOR EACH ROW EXECUTE FUNCTION "po_lines_per_received"();
--> statement-breakpoint
-- The queue
CREATE TABLE "progress_queue" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "kind" text NOT NULL,
  "ref_id" uuid NOT NULL,
  "queued_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "progress_queue_kind" CHECK ("kind" IN ('mr', 'order', 'cpo'))
);
--> statement-breakpoint
ALTER TABLE "progress_queue" ADD CONSTRAINT "progress_queue_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "progress_queue_tenant" ON "progress_queue" USING btree ("tenant_id", "kind");
--> statement-breakpoint
ALTER TABLE "progress_queue" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "progress_queue" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "progress_queue" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- Queue documents of a kind (none given: nothing), and tell the app (transaction-local)
CREATE FUNCTION "progress_enqueue"(tenant uuid, k text, ids uuid[]) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF ids IS NULL OR cardinality(ids) = 0 THEN RETURN; END IF;
  -- Written outside the company's own transaction (a migration, an owner's script): the daily check works it out
  IF coalesce(current_setting('app.tenant_id', true), '') <> tenant::text THEN RETURN; END IF;
  INSERT INTO "public"."progress_queue" (tenant_id, kind, ref_id) SELECT DISTINCT tenant, k, x FROM unnest(ids) AS x WHERE x IS NOT NULL;
  PERFORM set_config('app.progress_queued', '1', true);
END
$$;
--> statement-breakpoint
-- The MRs of MR lines, with the MRs whose lines those re-order (a re-order MR covers its parent line)
CREATE FUNCTION "progress_mrs_of_lines"(line_ids uuid[]) RETURNS uuid[] LANGUAGE sql STABLE AS $$
  SELECT coalesce(array_agg(DISTINCT x), '{}') FROM (
    SELECT l.mr_id AS x FROM "public"."mr_lines" l WHERE l.id = ANY(line_ids)
    UNION SELECT p.mr_id FROM "public"."mr_lines" l JOIN "public"."mr_lines" p ON p.id = l.parent_line_id WHERE l.id = ANY(line_ids)
  ) s
$$;
--> statement-breakpoint
CREATE FUNCTION "progress_mr_lines_queue"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  tenant uuid;
  mrs uuid[] := '{}';
  parents uuid[] := '{}';
BEGIN
  IF TG_OP <> 'INSERT' THEN tenant := OLD.tenant_id; mrs := mrs || OLD.mr_id; parents := parents || OLD.parent_line_id; END IF;
  IF TG_OP <> 'DELETE' THEN tenant := NEW.tenant_id; mrs := mrs || NEW.mr_id; parents := parents || NEW.parent_line_id; END IF;
  PERFORM progress_enqueue(tenant, 'mr', mrs || (SELECT coalesce(array_agg(p.mr_id), '{}') FROM "public"."mr_lines" p WHERE p.id = ANY(parents)));
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "progress_mr_lines_queue" AFTER INSERT OR DELETE OR UPDATE OF "quantity", "decision", "approved_qty", "issued_qty", "parent_line_id", "mr_id" ON "mr_lines"
  FOR EACH ROW EXECUTE FUNCTION "progress_mr_lines_queue"();
--> statement-breakpoint
CREATE FUNCTION "progress_po_lines_queue"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  tenant uuid;
  line uuid;
  lines uuid[] := '{}';
BEGIN
  IF TG_OP <> 'INSERT' THEN tenant := OLD.tenant_id; line := OLD.id; lines := lines || OLD.mr_line_id; END IF;
  IF TG_OP <> 'DELETE' THEN tenant := NEW.tenant_id; line := NEW.id; lines := lines || NEW.mr_line_id; END IF;
  lines := lines || (SELECT coalesce(array_agg(m.to_line_id), '{}') FROM "public"."supply_moves" m WHERE m.po_line_id = line);
  PERFORM progress_enqueue(tenant, 'mr', progress_mrs_of_lines(lines));
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "progress_po_lines_queue" AFTER INSERT OR DELETE OR UPDATE OF "quantity_stock", "received_stock", "closed_short_stock", "status", "mr_line_id" ON "po_lines"
  FOR EACH ROW EXECUTE FUNCTION "progress_po_lines_queue"();
--> statement-breakpoint
CREATE FUNCTION "progress_supply_moves_queue"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  tenant uuid;
  lines uuid[] := '{}';
  po_lines uuid[] := '{}';
BEGIN
  IF TG_OP <> 'INSERT' THEN tenant := OLD.tenant_id; lines := lines || OLD.to_line_id || OLD.from_line_id; po_lines := po_lines || OLD.po_line_id; END IF;
  IF TG_OP <> 'DELETE' THEN tenant := NEW.tenant_id; lines := lines || NEW.to_line_id || NEW.from_line_id; po_lines := po_lines || NEW.po_line_id; END IF;
  PERFORM progress_enqueue(tenant, 'mr', progress_mrs_of_lines(lines || (SELECT coalesce(array_agg(p.mr_line_id), '{}') FROM "public"."po_lines" p WHERE p.id = ANY(po_lines))));
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "progress_supply_moves_queue" AFTER INSERT OR UPDATE OR DELETE ON "supply_moves"
  FOR EACH ROW EXECUTE FUNCTION "progress_supply_moves_queue"();
--> statement-breakpoint
CREATE FUNCTION "progress_dispatch_lines_queue"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  tenant uuid;
  orders uuid[] := '{}';
BEGIN
  IF TG_OP <> 'INSERT' THEN tenant := OLD.tenant_id; orders := orders || OLD.order_id; END IF;
  IF TG_OP <> 'DELETE' THEN tenant := NEW.tenant_id; orders := orders || NEW.order_id; END IF;
  PERFORM progress_enqueue(tenant, 'order', orders);
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "progress_dispatch_lines_queue" AFTER INSERT OR DELETE OR UPDATE OF "quantity", "order_id" ON "dispatch_lines"
  FOR EACH ROW EXECUTE FUNCTION "progress_dispatch_lines_queue"();
--> statement-breakpoint
CREATE TRIGGER "progress_customer_return_lines_queue" AFTER INSERT OR DELETE OR UPDATE OF "quantity", "order_id" ON "customer_return_lines"
  FOR EACH ROW EXECUTE FUNCTION "progress_dispatch_lines_queue"();
--> statement-breakpoint
CREATE FUNCTION "progress_orders_queue"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM progress_enqueue(NEW.tenant_id, 'order', ARRAY[NEW.id]);
  IF OLD.customer_po_id IS DISTINCT FROM NEW.customer_po_id THEN PERFORM progress_enqueue(NEW.tenant_id, 'cpo', ARRAY[OLD.customer_po_id, NEW.customer_po_id]); END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "progress_orders_queue" AFTER UPDATE OF "quantity", "customer_po_id" ON "orders_received"
  FOR EACH ROW WHEN (OLD.quantity IS DISTINCT FROM NEW.quantity OR OLD.customer_po_id IS DISTINCT FROM NEW.customer_po_id) EXECUTE FUNCTION "progress_orders_queue"();
--> statement-breakpoint
-- A document's status moved: the MR itself (and the MRs its lines re-order), a PO's MRs, a dispatch's or a return's
-- Orders, an Order's Customer PO
CREATE FUNCTION "progress_documents_queue"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "public"."material_requisitions" m WHERE m.id = NEW.id) THEN
    PERFORM progress_enqueue(NEW.tenant_id, 'mr', ARRAY[NEW.id]
      || (SELECT coalesce(array_agg(DISTINCT p.mr_id), '{}') FROM "public"."mr_lines" l JOIN "public"."mr_lines" p ON p.id = l.parent_line_id WHERE l.mr_id = NEW.id));
  ELSIF NEW.doc_type = 'PO' THEN
    PERFORM progress_enqueue(NEW.tenant_id, 'mr', progress_mrs_of_lines((SELECT coalesce(array_agg(l.mr_line_id), '{}') FROM "public"."po_lines" l WHERE l.po_id = NEW.id)
      || (SELECT coalesce(array_agg(m.to_line_id), '{}') FROM "public"."supply_moves" m JOIN "public"."po_lines" l ON l.id = m.po_line_id WHERE l.po_id = NEW.id)));
  ELSIF NEW.doc_type = 'DSP' THEN
    PERFORM progress_enqueue(NEW.tenant_id, 'order', (SELECT coalesce(array_agg(DISTINCT l.order_id), '{}') FROM "public"."dispatch_lines" l WHERE l.dispatch_id = NEW.id));
  ELSIF NEW.doc_type = 'CRT' THEN
    PERFORM progress_enqueue(NEW.tenant_id, 'order', (SELECT coalesce(array_agg(DISTINCT l.order_id), '{}') FROM "public"."customer_return_lines" l WHERE l.return_id = NEW.id));
  ELSIF NEW.doc_type = 'OR' THEN
    PERFORM progress_enqueue(NEW.tenant_id, 'cpo', (SELECT coalesce(array_agg(o.customer_po_id), '{}') FROM "public"."orders_received" o WHERE o.id = NEW.id));
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "progress_documents_queue" AFTER UPDATE OF "status" ON "documents"
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.doc_type IN ('MR', 'PRQ', 'JMD', 'PO', 'DSP', 'CRT', 'OR')) EXECUTE FUNCTION "progress_documents_queue"();
