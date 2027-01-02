-- Job work as three documents (the architecture flow: jobwork_orders, jobwork_challans, jobwork_receipts). The Job
-- Work Order stays the order; what it sends is its Job Work Challan (JWC, the delivery challan that travels with the
-- goods), and each time something comes back is a Job Work Receipt (JWR) with the job worker's own challan number.
-- Those already sent and received get their documents here, numbered in the order they happened
INSERT INTO "meta"."doc_type_statuses" (doc_type, status) VALUES ('JWC', 'sent'), ('JWC', 'cancelled'), ('JWR', 'received'), ('JWR', 'cancelled') ON CONFLICT DO NOTHING;
--> statement-breakpoint
CREATE TABLE "job_work_challans" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"jwo_id" uuid NOT NULL,
	"challan_date" date NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"unit" text NOT NULL,
	"vehicle" text,
	"transporter" text,
	"eway_bill" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_work_challans_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "job_work_challans_quantity" CHECK ("job_work_challans"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "job_work_receipts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"jwo_id" uuid NOT NULL,
	"output_id" uuid NOT NULL,
	"receipt_date" date NOT NULL,
	"vendor_challan_no" text,
	"vendor_challan_date" date,
	"vehicle" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_work_receipts_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "job_work_receipts_texts" CHECK (("job_work_receipts"."vendor_challan_no" is null or length("job_work_receipts"."vendor_challan_no") <= 60) and ("job_work_receipts"."vehicle" is null or length("job_work_receipts"."vehicle") <= 60))
);
--> statement-breakpoint
ALTER TABLE "job_work_challans" ADD CONSTRAINT "job_work_challans_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_challans" ADD CONSTRAINT "job_work_challans_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_challans" ADD CONSTRAINT "job_work_challans_jwo_fk" FOREIGN KEY ("tenant_id","jwo_id") REFERENCES "public"."job_work_orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_receipts" ADD CONSTRAINT "job_work_receipts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_receipts" ADD CONSTRAINT "job_work_receipts_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_receipts" ADD CONSTRAINT "job_work_receipts_jwo_fk" FOREIGN KEY ("tenant_id","jwo_id") REFERENCES "public"."job_work_orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_receipts" ADD CONSTRAINT "job_work_receipts_output_fk" FOREIGN KEY ("tenant_id","output_id") REFERENCES "public"."work_order_outputs"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "job_work_challans_jwo" ON "job_work_challans" USING btree ("tenant_id","jwo_id");
--> statement-breakpoint
CREATE INDEX "job_work_receipts_jwo_fk_idx" ON "job_work_receipts" USING btree ("tenant_id","jwo_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "job_work_receipts_output" ON "job_work_receipts" USING btree ("tenant_id","output_id");
--> statement-breakpoint
ALTER TABLE "job_work_challans" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "job_work_challans" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_work_challans" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "job_work_receipts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "job_work_receipts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_work_receipts" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- The challan of every job work order sent before
CREATE TEMP TABLE "jwc_old" AS
SELECT gen_random_uuid() AS doc_id, j."id" AS jwo_id, j."tenant_id", d."company_id", d."plant_id", j."sent_at", j."sent_by", j."quantity", j."vehicle", j."transporter", j."eway_bill", op."in_unit",
  (j."sent_at" AT TIME ZONE co."time_zone")::date AS day, extract(year FROM j."sent_at" AT TIME ZONE co."time_zone")::int AS yr
FROM "job_work_orders" j JOIN "documents" d ON d."id" = j."id" JOIN "companies" co ON co."id" = d."company_id"
JOIN "work_order_operations" op ON op."wo_id" = j."wo_id" AND op."seq" = j."seq"
WHERE j."sent_at" IS NOT NULL;
--> statement-breakpoint
INSERT INTO "documents" ("id", "tenant_id", "doc_type", "number", "status", "company_id", "plant_id", "created_by", "created_at", "updated_at")
SELECT doc_id, "tenant_id", 'JWC', 'JWC-' || yr || '-' || lpad((row_number() OVER (PARTITION BY "tenant_id", "company_id", yr ORDER BY "sent_at", jwo_id))::text, 4, '0'), 'sent', "company_id", "plant_id", "sent_by", "sent_at", "sent_at"
FROM "jwc_old";
--> statement-breakpoint
INSERT INTO "job_work_challans" ("id", "tenant_id", "jwo_id", "challan_date", "quantity", "unit", "vehicle", "transporter", "eway_bill", "created_by", "created_at")
SELECT doc_id, "tenant_id", jwo_id, day, "quantity", "in_unit", "vehicle", "transporter", "eway_bill", "sent_by", "sent_at" FROM "jwc_old";
--> statement-breakpoint
INSERT INTO "number_range_counters" ("tenant_id", "doc_type", "company_id", "period_key", "next_value")
SELECT "tenant_id", 'JWC', "company_id", 'Y' || yr, count(*) + 1 FROM "jwc_old" GROUP BY "tenant_id", "company_id", yr;
--> statement-breakpoint
INSERT INTO "document_links" ("tenant_id", "from_id", "to_id", "relation") SELECT "tenant_id", jwo_id, doc_id, 'challan' FROM "jwc_old";
--> statement-breakpoint
DROP TABLE "jwc_old";
--> statement-breakpoint
-- The receipt of everything that came back before (a cancelled entry: a cancelled receipt)
CREATE TEMP TABLE "jwr_old" AS
SELECT gen_random_uuid() AS doc_id, o."id" AS output_id, o."job_work_id" AS jwo_id, o."tenant_id", d."company_id", d."plant_id", o."created_at", o."created_by", o."cancelled_at",
  (o."created_at" AT TIME ZONE co."time_zone")::date AS day, extract(year FROM o."created_at" AT TIME ZONE co."time_zone")::int AS yr
FROM "work_order_outputs" o JOIN "documents" d ON d."id" = o."job_work_id" JOIN "companies" co ON co."id" = d."company_id"
WHERE o."job_work_id" IS NOT NULL;
--> statement-breakpoint
INSERT INTO "documents" ("id", "tenant_id", "doc_type", "number", "status", "company_id", "plant_id", "created_by", "created_at", "updated_at")
SELECT doc_id, "tenant_id", 'JWR', 'JWR-' || yr || '-' || lpad((row_number() OVER (PARTITION BY "tenant_id", "company_id", yr ORDER BY "created_at", output_id))::text, 4, '0'),
  CASE WHEN "cancelled_at" IS NULL THEN 'received' ELSE 'cancelled' END, "company_id", "plant_id", "created_by", "created_at", coalesce("cancelled_at", "created_at")
FROM "jwr_old";
--> statement-breakpoint
INSERT INTO "job_work_receipts" ("id", "tenant_id", "jwo_id", "output_id", "receipt_date", "created_by", "created_at")
SELECT doc_id, "tenant_id", jwo_id, output_id, day, "created_by", "created_at" FROM "jwr_old";
--> statement-breakpoint
INSERT INTO "number_range_counters" ("tenant_id", "doc_type", "company_id", "period_key", "next_value")
SELECT "tenant_id", 'JWR', "company_id", 'Y' || yr, count(*) + 1 FROM "jwr_old" GROUP BY "tenant_id", "company_id", yr;
--> statement-breakpoint
INSERT INTO "document_links" ("tenant_id", "from_id", "to_id", "relation") SELECT "tenant_id", jwo_id, doc_id, 'receipt' FROM "jwr_old";
--> statement-breakpoint
DROP TABLE "jwr_old";
