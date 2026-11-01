CREATE TABLE "job_card_row_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"row_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"batch_id" uuid,
	"name" text NOT NULL,
	"order_quantity" integer,
	"ups" integer NOT NULL,
	"production_qty" integer NOT NULL,
	CONSTRAINT "job_card_row_batches_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "job_card_row_batches_figures" CHECK ("job_card_row_batches"."ups" >= 0 and ("job_card_row_batches"."order_quantity" is null or "job_card_row_batches"."order_quantity" >= 0) and "job_card_row_batches"."production_qty" >= 0)
);
--> statement-breakpoint
CREATE TABLE "job_card_rows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"artwork_id" uuid NOT NULL,
	"artwork_number" text NOT NULL,
	"sob_id" uuid NOT NULL,
	"sob_number" text NOT NULL,
	"order_id" uuid NOT NULL,
	"order_number" text NOT NULL,
	"client_name" text NOT NULL,
	"product_name" text NOT NULL,
	"ups" integer NOT NULL,
	"order_quantity" integer NOT NULL,
	"production_qty" integer NOT NULL,
	CONSTRAINT "job_card_rows_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "job_card_rows_figures" CHECK ("job_card_rows"."ups" > 0 and "job_card_rows"."order_quantity" >= 0 and "job_card_rows"."production_qty" >= 0)
);
--> statement-breakpoint
ALTER TABLE "job_card_row_batches" ADD CONSTRAINT "job_card_row_batches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_row_batches" ADD CONSTRAINT "job_card_row_batches_row_fk" FOREIGN KEY ("tenant_id","row_id") REFERENCES "public"."job_card_rows"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_rows" ADD CONSTRAINT "job_card_rows_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_rows" ADD CONSTRAINT "job_card_rows_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_rows" ADD CONSTRAINT "job_card_rows_artwork_fk" FOREIGN KEY ("tenant_id","artwork_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_rows" ADD CONSTRAINT "job_card_rows_sob_fk" FOREIGN KEY ("tenant_id","sob_id") REFERENCES "public"."sales_order_bookings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_rows" ADD CONSTRAINT "job_card_rows_order_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."orders_received"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "job_card_row_batches_line" ON "job_card_row_batches" USING btree ("tenant_id","row_id","line_no");--> statement-breakpoint
CREATE INDEX "job_card_row_batches_batch" ON "job_card_row_batches" USING btree ("tenant_id","batch_id");--> statement-breakpoint
CREATE UNIQUE INDEX "job_card_rows_line" ON "job_card_rows" USING btree ("tenant_id","card_id","line_no");--> statement-breakpoint
CREATE INDEX "job_card_rows_order" ON "job_card_rows" USING btree ("tenant_id","order_id");--> statement-breakpoint
CREATE INDEX "job_card_rows_sob" ON "job_card_rows" USING btree ("tenant_id","sob_id");--> statement-breakpoint
-- The cards' rows out of job_cards.rows (jsonb) into their own tables, in their order (line 1, 2 …), each batch under
-- its row; the ids are made here. The cards' row-level security is relaxed for the copy only (the owner reads every
-- tenant's cards), then forced again.
ALTER TABLE "job_cards" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
INSERT INTO "job_card_rows" ("tenant_id", "card_id", "line_no", "artwork_id", "artwork_number", "sob_id", "sob_number", "order_id", "order_number", "client_name", "product_name", "ups", "order_quantity", "production_qty")
SELECT jc."tenant_id", jc."id", x.n::int, (x.r->>'artworkId')::uuid, coalesce(x.r->>'artworkNumber', ''), (x.r->>'sobId')::uuid, coalesce(x.r->>'sobNumber', ''),
  (x.r->>'orderId')::uuid, coalesce(x.r->>'orderNumber', ''), coalesce(x.r->>'clientName', ''), coalesce(x.r->>'productName', ''),
  (x.r->>'ups')::int, (x.r->>'orderQuantity')::int, (x.r->>'productionQty')::int
FROM "job_cards" jc CROSS JOIN LATERAL jsonb_array_elements(jc."rows") WITH ORDINALITY AS x(r, n);--> statement-breakpoint
INSERT INTO "job_card_row_batches" ("tenant_id", "row_id", "line_no", "batch_id", "name", "order_quantity", "ups", "production_qty")
SELECT jr."tenant_id", jr."id", b.n::int, nullif(b.v->>'batchId', '')::uuid, coalesce(b.v->>'name', ''), (b.v->>'orderQuantity')::int,
  coalesce((b.v->>'ups')::int, 0), coalesce((b.v->>'productionQty')::int, 0)
FROM "job_cards" jc CROSS JOIN LATERAL jsonb_array_elements(jc."rows") WITH ORDINALITY AS x(r, n)
JOIN "job_card_rows" jr ON jr."tenant_id" = jc."tenant_id" AND jr."card_id" = jc."id" AND jr."line_no" = x.n
CROSS JOIN LATERAL jsonb_array_elements(coalesce(x.r->'batches', '[]'::jsonb)) WITH ORDINALITY AS b(v, n);--> statement-breakpoint
ALTER TABLE "job_cards" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- Row-level security for the new tables (same policy as 0001_tenant_isolation)
ALTER TABLE "job_card_rows" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_card_rows" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_card_rows"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "job_card_row_batches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_card_row_batches" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_card_row_batches"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "job_cards" DROP COLUMN "rows";