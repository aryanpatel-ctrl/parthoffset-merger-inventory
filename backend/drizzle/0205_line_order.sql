-- A row order on the line tables that had none (ERPNext comparison 2026-12-01, item 7; ERPNext: every child row's
-- idx): line_no on each, numbered within its parent. Rows there now are numbered in the order they show today (a
-- quote's or award's lines by their RFQ line, a GRN inspection's by its GRN line, a customer return's by its dispatch
-- line, the rest in the order they were written); a new line is numbered by the database (the next number of its
-- parent, the trigger next_line_no) unless the service gives it; unique within the parent. The lists read in this
-- order. The other tables the comparison counted are histories ordered by their time (decisions, responses, timers,
-- versions, bills), link tables (roles, work centres), or lists shown sorted by a name (an item's units, an RFQ's
-- suppliers, MRP's proposals): their order is their timestamp, key or name.
CREATE OR REPLACE FUNCTION "next_line_no"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  parent text := TG_ARGV[0];
  n integer;
BEGIN
  IF NEW.line_no IS NOT NULL THEN RETURN NEW; END IF;
  -- One new line of a parent at a time (two people adding lines at once get the next numbers, never the same one); the
  -- lines its statement wrote before it count too (a row trigger sees them)
  EXECUTE format('SELECT pg_advisory_xact_lock(hashtextextended(%L || ''|'' || ($1).%I::text, 0))', TG_TABLE_NAME, parent) USING NEW;
  EXECUTE format('SELECT coalesce(max(line_no), 0) + 1 FROM %I.%I WHERE %I = ($1).%I', TG_TABLE_SCHEMA, TG_TABLE_NAME, parent, parent) USING NEW INTO n;
  NEW.line_no := n;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER TABLE "customer_return_lines" ADD COLUMN IF NOT EXISTS "line_no" integer;
--> statement-breakpoint
UPDATE "customer_return_lines" y SET line_no = n.rn FROM (SELECT x.id, row_number() OVER (PARTITION BY x.return_id ORDER BY o.line_no, x.ctid) AS rn FROM "customer_return_lines" x left join dispatch_lines o on o.id = x.dispatch_line_id) n WHERE y.id = n.id AND y.line_no IS NULL;
--> statement-breakpoint
ALTER TABLE "customer_return_lines" ALTER COLUMN "line_no" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "customer_return_lines" ADD CONSTRAINT "customer_return_lines_line_no_positive" CHECK ("line_no" > 0);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "customer_return_lines_line_no" ON "customer_return_lines" USING btree ("return_id", "line_no");
--> statement-breakpoint
CREATE TRIGGER "customer_return_lines_line_no" BEFORE INSERT ON "customer_return_lines" FOR EACH ROW EXECUTE FUNCTION "next_line_no"('return_id');
--> statement-breakpoint
ALTER TABLE "grn_inspection_lines" ADD COLUMN IF NOT EXISTS "line_no" integer;
--> statement-breakpoint
UPDATE "grn_inspection_lines" y SET line_no = n.rn FROM (SELECT x.id, row_number() OVER (PARTITION BY x.inspection_id ORDER BY o.line_no, x.ctid) AS rn FROM "grn_inspection_lines" x left join grn_lines o on o.id = x.grn_line_id) n WHERE y.id = n.id AND y.line_no IS NULL;
--> statement-breakpoint
ALTER TABLE "grn_inspection_lines" ALTER COLUMN "line_no" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "grn_inspection_lines" ADD CONSTRAINT "grn_inspection_lines_line_no_positive" CHECK ("line_no" > 0);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "grn_inspection_lines_line_no" ON "grn_inspection_lines" USING btree ("inspection_id", "line_no");
--> statement-breakpoint
CREATE TRIGGER "grn_inspection_lines_line_no" BEFORE INSERT ON "grn_inspection_lines" FOR EACH ROW EXECUTE FUNCTION "next_line_no"('inspection_id');
--> statement-breakpoint
ALTER TABLE "quote_lines" ADD COLUMN IF NOT EXISTS "line_no" integer;
--> statement-breakpoint
UPDATE "quote_lines" y SET line_no = n.rn FROM (SELECT x.id, row_number() OVER (PARTITION BY x.quote_id ORDER BY o.line_no, x.ctid) AS rn FROM "quote_lines" x left join rfq_lines o on o.id = x.rfq_line_id) n WHERE y.id = n.id AND y.line_no IS NULL;
--> statement-breakpoint
ALTER TABLE "quote_lines" ALTER COLUMN "line_no" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "quote_lines" ADD CONSTRAINT "quote_lines_line_no_positive" CHECK ("line_no" > 0);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "quote_lines_line_no" ON "quote_lines" USING btree ("quote_id", "line_no");
--> statement-breakpoint
CREATE TRIGGER "quote_lines_line_no" BEFORE INSERT ON "quote_lines" FOR EACH ROW EXECUTE FUNCTION "next_line_no"('quote_id');
--> statement-breakpoint
ALTER TABLE "review_awards" ADD COLUMN IF NOT EXISTS "line_no" integer;
--> statement-breakpoint
UPDATE "review_awards" y SET line_no = n.rn FROM (SELECT x.id, row_number() OVER (PARTITION BY x.review_id ORDER BY o.line_no, x.ctid) AS rn FROM "review_awards" x left join rfq_lines o on o.id = x.rfq_line_id) n WHERE y.id = n.id AND y.line_no IS NULL;
--> statement-breakpoint
ALTER TABLE "review_awards" ALTER COLUMN "line_no" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "review_awards" ADD CONSTRAINT "review_awards_line_no_positive" CHECK ("line_no" > 0);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "review_awards_line_no" ON "review_awards" USING btree ("review_id", "line_no");
--> statement-breakpoint
CREATE TRIGGER "review_awards_line_no" BEFORE INSERT ON "review_awards" FOR EACH ROW EXECUTE FUNCTION "next_line_no"('review_id');
--> statement-breakpoint
ALTER TABLE "material_issue_lots" ADD COLUMN IF NOT EXISTS "line_no" integer;
--> statement-breakpoint
UPDATE "material_issue_lots" y SET line_no = n.rn FROM (SELECT x.id, row_number() OVER (PARTITION BY x.line_id ORDER BY x.ctid) AS rn FROM "material_issue_lots" x ) n WHERE y.id = n.id AND y.line_no IS NULL;
--> statement-breakpoint
ALTER TABLE "material_issue_lots" ALTER COLUMN "line_no" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "material_issue_lots" ADD CONSTRAINT "material_issue_lots_line_no_positive" CHECK ("line_no" > 0);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "material_issue_lots_line_no" ON "material_issue_lots" USING btree ("line_id", "line_no");
--> statement-breakpoint
CREATE TRIGGER "material_issue_lots_line_no" BEFORE INSERT ON "material_issue_lots" FOR EACH ROW EXECUTE FUNCTION "next_line_no"('line_id');
--> statement-breakpoint
ALTER TABLE "operation_card_row_materials" ADD COLUMN IF NOT EXISTS "line_no" integer;
--> statement-breakpoint
UPDATE "operation_card_row_materials" y SET line_no = n.rn FROM (SELECT x.id, row_number() OVER (PARTITION BY x.row_id ORDER BY x.ctid) AS rn FROM "operation_card_row_materials" x ) n WHERE y.id = n.id AND y.line_no IS NULL;
--> statement-breakpoint
ALTER TABLE "operation_card_row_materials" ALTER COLUMN "line_no" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "operation_card_row_materials" ADD CONSTRAINT "operation_card_row_materials_line_no_positive" CHECK ("line_no" > 0);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "operation_card_row_materials_line_no" ON "operation_card_row_materials" USING btree ("row_id", "line_no");
--> statement-breakpoint
CREATE TRIGGER "operation_card_row_materials_line_no" BEFORE INSERT ON "operation_card_row_materials" FOR EACH ROW EXECUTE FUNCTION "next_line_no"('row_id');
--> statement-breakpoint
ALTER TABLE "operation_card_row_waste" ADD COLUMN IF NOT EXISTS "line_no" integer;
--> statement-breakpoint
UPDATE "operation_card_row_waste" y SET line_no = n.rn FROM (SELECT x.id, row_number() OVER (PARTITION BY x.row_id ORDER BY x.ctid) AS rn FROM "operation_card_row_waste" x ) n WHERE y.id = n.id AND y.line_no IS NULL;
--> statement-breakpoint
ALTER TABLE "operation_card_row_waste" ALTER COLUMN "line_no" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "operation_card_row_waste" ADD CONSTRAINT "operation_card_row_waste_line_no_positive" CHECK ("line_no" > 0);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "operation_card_row_waste_line_no" ON "operation_card_row_waste" USING btree ("row_id", "line_no");
--> statement-breakpoint
CREATE TRIGGER "operation_card_row_waste_line_no" BEFORE INSERT ON "operation_card_row_waste" FOR EACH ROW EXECUTE FUNCTION "next_line_no"('row_id');
--> statement-breakpoint
ALTER TABLE "job_card_products" ADD COLUMN IF NOT EXISTS "line_no" integer;
--> statement-breakpoint
UPDATE "job_card_products" y SET line_no = n.rn FROM (SELECT x.id, row_number() OVER (PARTITION BY x.card_id ORDER BY x.created_at, x.ctid) AS rn FROM "job_card_products" x ) n WHERE y.id = n.id AND y.line_no IS NULL;
--> statement-breakpoint
ALTER TABLE "job_card_products" ALTER COLUMN "line_no" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "job_card_products" ADD CONSTRAINT "job_card_products_line_no_positive" CHECK ("line_no" > 0);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "job_card_products_line_no" ON "job_card_products" USING btree ("card_id", "line_no");
--> statement-breakpoint
CREATE TRIGGER "job_card_products_line_no" BEFORE INSERT ON "job_card_products" FOR EACH ROW EXECUTE FUNCTION "next_line_no"('card_id');
--> statement-breakpoint
ALTER TABLE "job_card_materials" ADD COLUMN IF NOT EXISTS "line_no" integer;
--> statement-breakpoint
UPDATE "job_card_materials" y SET line_no = n.rn FROM (SELECT x.id, row_number() OVER (PARTITION BY x.card_id ORDER BY x.created_at, x.ctid) AS rn FROM "job_card_materials" x ) n WHERE y.id = n.id AND y.line_no IS NULL;
--> statement-breakpoint
ALTER TABLE "job_card_materials" ALTER COLUMN "line_no" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "job_card_materials" ADD CONSTRAINT "job_card_materials_line_no_positive" CHECK ("line_no" > 0);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "job_card_materials_line_no" ON "job_card_materials" USING btree ("card_id", "line_no");
--> statement-breakpoint
CREATE TRIGGER "job_card_materials_line_no" BEFORE INSERT ON "job_card_materials" FOR EACH ROW EXECUTE FUNCTION "next_line_no"('card_id');
--> statement-breakpoint
ALTER TABLE "production_receipt_operations" ADD COLUMN IF NOT EXISTS "line_no" integer;
--> statement-breakpoint
UPDATE "production_receipt_operations" y SET line_no = n.rn FROM (SELECT x.id, row_number() OVER (PARTITION BY x.receipt_id ORDER BY x.ctid) AS rn FROM "production_receipt_operations" x ) n WHERE y.id = n.id AND y.line_no IS NULL;
--> statement-breakpoint
ALTER TABLE "production_receipt_operations" ALTER COLUMN "line_no" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "production_receipt_operations" ADD CONSTRAINT "production_receipt_operations_line_no_positive" CHECK ("line_no" > 0);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "production_receipt_operations_line_no" ON "production_receipt_operations" USING btree ("receipt_id", "line_no");
--> statement-breakpoint
CREATE TRIGGER "production_receipt_operations_line_no" BEFORE INSERT ON "production_receipt_operations" FOR EACH ROW EXECUTE FUNCTION "next_line_no"('receipt_id');