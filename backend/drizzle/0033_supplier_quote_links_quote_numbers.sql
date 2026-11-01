-- Supplier quote links (one per invited supplier, kept as SHA-256 hashes), quote numbers (QT-{YYYY}-{####}: the
-- supplier's quote on an RFQ is a document, its revisions keep its number), where a quote came from (buyer /
-- supplier_link) and its landed value (taxable + charges + GST that can't be claimed back). Quotes recorded before
-- this get their documents, numbers and landed values here.
CREATE TABLE "rfq_supplier_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"rfq_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"email" text,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"opened_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_reason" text,
	"replaced_by_id" uuid,
	"sent_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rfq_supplier_links_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "rfq_supplier_links_revoked_reason" CHECK ("rfq_supplier_links"."revoked_reason" is null or "rfq_supplier_links"."revoked_reason" in ('withdrawn', 'replaced', 'cancelled', 'closed'))
);
--> statement-breakpoint
DROP INDEX "quotes_revision";--> statement-breakpoint
ALTER TABLE "quote_lines" ADD COLUMN "landed_amount" numeric(18, 2);--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "doc_id" uuid;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "gst_creditable" boolean;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "landed_amount" numeric(18, 2);--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "source" text DEFAULT 'buyer' NOT NULL;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "link_id" uuid;--> statement-breakpoint
ALTER TABLE "quotes" ADD COLUMN "contact_name" text;--> statement-breakpoint
-- received_via (manual / portal) becomes source (buyer / supplier_link)
UPDATE "quotes" SET "source" = 'supplier_link' WHERE "received_via" = 'portal';--> statement-breakpoint
ALTER TABLE "quotes" DROP COLUMN "received_via";--> statement-breakpoint
-- GST claimed back: the supplier may charge it (registered / SEZ) and the setting stock.gst_input_credit (the most
-- specific value set for the RFQ's plant, company or tenant; default yes) says so
UPDATE "quotes" q SET "gst_creditable" = s."gst_registration_type" in ('registered', 'sez') AND coalesce((
  select (st."value" #>> '{}')::boolean from "settings" st
  where st."tenant_id" = q."tenant_id" and st."key" = 'stock.gst_input_credit'
    and (st."plant_id" = r."plant_id" or (st."plant_id" is null and st."company_id" = r."company_id") or (st."plant_id" is null and st."company_id" is null))
  order by (st."plant_id" is not null) desc, (st."company_id" is not null) desc limit 1), true)
FROM "suppliers" s, "rfqs" r WHERE s."id" = q."supplier_id" AND r."id" = q."rfq_id";--> statement-breakpoint
-- Each line: taxable + its share of the quote's charges (by taxable value; by quantity when nothing has one) + its
-- GST when it can't be claimed back; the quote: the sum of its lines
WITH t AS (SELECT "quote_id", sum("taxable_amount") AS taxable, sum("quantity") AS qty FROM "quote_lines" GROUP BY "quote_id")
UPDATE "quote_lines" l SET "landed_amount" = round(l."taxable_amount"
    + (q."freight_charges" + q."packing_charges" + q."other_charges") * CASE WHEN t.taxable > 0 THEN l."taxable_amount" / t.taxable WHEN t.qty > 0 THEN l."quantity" / t.qty ELSE 0 END
    + CASE WHEN q."gst_creditable" THEN 0 ELSE l."gst_amount" END, 2)
FROM "quotes" q, t WHERE q."id" = l."quote_id" AND t."quote_id" = l."quote_id";--> statement-breakpoint
UPDATE "quotes" q SET "landed_amount" = coalesce((SELECT sum(l."landed_amount") FROM "quote_lines" l WHERE l."quote_id" = q."id"), 0);--> statement-breakpoint
-- One quote document per supplier and RFQ, its revisions sharing it; after a removal the next quote is a new one
CREATE TEMP TABLE "quote_chain_rows" AS
SELECT q."id", q."tenant_id", q."rfq_id", q."supplier_id", q."status", q."created_at",
  coalesce(sum(CASE WHEN q."status" = 'removed' THEN 1 ELSE 0 END) OVER (PARTITION BY q."rfq_id", q."supplier_id" ORDER BY q."revision" ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS chain
FROM "quotes" q;--> statement-breakpoint
CREATE TEMP TABLE "quote_chains" AS
SELECT gen_random_uuid() AS doc_id, c.*, r."company_id", r."plant_id", extract(year FROM c.first_at AT TIME ZONE co."time_zone")::int AS yr
FROM (SELECT "tenant_id", "rfq_id", "supplier_id", chain, min("created_at") AS first_at, bool_or("status" = 'removed') AS removed FROM "quote_chain_rows" GROUP BY 1, 2, 3, 4) c
JOIN "rfqs" r ON r."id" = c."rfq_id" JOIN "companies" co ON co."id" = r."company_id";--> statement-breakpoint
INSERT INTO "documents" ("id", "tenant_id", "doc_type", "number", "status", "company_id", "plant_id", "created_at", "updated_at")
SELECT doc_id, "tenant_id", 'QT', 'QT-' || yr || '-' || lpad((row_number() OVER (PARTITION BY "tenant_id", "company_id", yr ORDER BY first_at, "rfq_id", "supplier_id", chain))::text, 4, '0'),
  CASE WHEN removed THEN 'removed' ELSE 'current' END, "company_id", "plant_id", first_at, first_at
FROM "quote_chains";--> statement-breakpoint
INSERT INTO "number_range_counters" ("tenant_id", "doc_type", "company_id", "period_key", "next_value")
SELECT "tenant_id", 'QT', "company_id", 'Y' || yr, count(*) + 1 FROM "quote_chains" GROUP BY "tenant_id", "company_id", yr;--> statement-breakpoint
INSERT INTO "document_links" ("tenant_id", "from_id", "to_id", "relation") SELECT "tenant_id", "rfq_id", doc_id, 'quoted_as' FROM "quote_chains";--> statement-breakpoint
UPDATE "quotes" q SET "doc_id" = c.doc_id FROM "quote_chain_rows" w JOIN "quote_chains" c ON c."rfq_id" = w."rfq_id" AND c."supplier_id" = w."supplier_id" AND c.chain = w.chain WHERE w."id" = q."id";--> statement-breakpoint
DROP TABLE "quote_chain_rows";--> statement-breakpoint
DROP TABLE "quote_chains";--> statement-breakpoint
ALTER TABLE "quote_lines" ALTER COLUMN "landed_amount" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "quotes" ALTER COLUMN "doc_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "quotes" ALTER COLUMN "gst_creditable" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "quotes" ALTER COLUMN "landed_amount" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "rfq_supplier_links" ADD CONSTRAINT "rfq_supplier_links_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rfq_supplier_links" ADD CONSTRAINT "rfq_supplier_links_rfq_fk" FOREIGN KEY ("tenant_id","rfq_id") REFERENCES "public"."rfqs"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rfq_supplier_links" ADD CONSTRAINT "rfq_supplier_links_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rfq_supplier_links" ADD CONSTRAINT "rfq_supplier_links_replaced_by_fk" FOREIGN KEY ("tenant_id","replaced_by_id") REFERENCES "public"."rfq_supplier_links"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "rfq_supplier_links_hash" ON "rfq_supplier_links" USING btree ("tenant_id","token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "rfq_supplier_links_one_live" ON "rfq_supplier_links" USING btree ("rfq_id","supplier_id") WHERE "rfq_supplier_links"."revoked_at" is null;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_doc_fk" FOREIGN KEY ("tenant_id","doc_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_link_fk" FOREIGN KEY ("tenant_id","link_id") REFERENCES "public"."rfq_supplier_links"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "quotes_revision" ON "quotes" USING btree ("doc_id","revision");--> statement-breakpoint
ALTER TABLE "quotes" ADD CONSTRAINT "quotes_source" CHECK ("quotes"."source" in ('buyer', 'supplier_link'));
