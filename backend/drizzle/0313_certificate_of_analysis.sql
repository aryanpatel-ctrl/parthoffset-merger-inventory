-- Certificate of Analysis (the old team's screen, 2026-12-21): what a customer is told about a product that went (or
-- goes) to them: the dispatch's client, PO, invoice / challan, product, batch and quantity, and per specification row
-- (dimension, paper, colours, coating, lamination, foils, emboss, pasting …) what the SOB asked, the finding and a
-- remark. Made by a person from a dispatched product line (or from an SOB whose Job Sheet is complete), never on its
-- own. A document (number COA-YYYY-####): completed (saved) → cancelled with a reason. One live certificate per SOB,
-- product and batch. coa_data keeps what it prints (specification, findings, remarks, packing, shippers) as typed.
-- Its rights (coa_read / coa_create / coa_update / coa_delete) go to the roles that hold the dispatch's rights now.
CREATE TABLE "certificates_of_analysis" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"dispatch_id" uuid,
	"order_id" uuid NOT NULL,
	"sob_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"product_name" text NOT NULL,
	"batch_no" text DEFAULT '' NOT NULL,
	"challan_no" text,
	"coa_date" date,
	"quantity" text,
	"coa_data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "certificates_of_analysis_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "certificates_of_analysis_product_name" CHECK (length("certificates_of_analysis"."product_name") between 1 and 200),
	CONSTRAINT "certificates_of_analysis_batch_no" CHECK (length("certificates_of_analysis"."batch_no") <= 500),
	CONSTRAINT "certificates_of_analysis_challan_no" CHECK ("certificates_of_analysis"."challan_no" is null or length("certificates_of_analysis"."challan_no") between 1 and 60),
	CONSTRAINT "certificates_of_analysis_quantity" CHECK ("certificates_of_analysis"."quantity" is null or length("certificates_of_analysis"."quantity") between 1 and 60),
	CONSTRAINT "certificates_of_analysis_coa_data" CHECK (jsonb_typeof("certificates_of_analysis"."coa_data") = 'object' and octet_length("certificates_of_analysis"."coa_data"::text) <= 200000),
	CONSTRAINT "certificates_of_analysis_cancelled" CHECK (("certificates_of_analysis"."cancelled_at" is null) = ("certificates_of_analysis"."cancel_reason" is null))
);
--> statement-breakpoint
ALTER TABLE "certificates_of_analysis" ADD CONSTRAINT "certificates_of_analysis_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "certificates_of_analysis" ADD CONSTRAINT "certificates_of_analysis_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "certificates_of_analysis" ADD CONSTRAINT "certificates_of_analysis_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "certificates_of_analysis" ADD CONSTRAINT "certificates_of_analysis_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "certificates_of_analysis" ADD CONSTRAINT "certificates_of_analysis_dispatch_fk" FOREIGN KEY ("tenant_id","dispatch_id") REFERENCES "public"."dispatches"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "certificates_of_analysis" ADD CONSTRAINT "certificates_of_analysis_order_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."orders_received"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "certificates_of_analysis" ADD CONSTRAINT "certificates_of_analysis_sob_fk" FOREIGN KEY ("tenant_id","sob_id") REFERENCES "public"."sales_order_bookings"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "certificates_of_analysis" ADD CONSTRAINT "certificates_of_analysis_client_fk" FOREIGN KEY ("tenant_id","client_id") REFERENCES "public"."clients"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "certificates_of_analysis_once" ON "certificates_of_analysis" USING btree ("tenant_id","sob_id",lower("product_name"),lower("batch_no")) WHERE "certificates_of_analysis"."cancelled_at" is null;
--> statement-breakpoint
CREATE INDEX "certificates_of_analysis_company_id_fk_idx" ON "certificates_of_analysis" USING btree ("tenant_id","company_id");
--> statement-breakpoint
CREATE INDEX "certificates_of_analysis_plant_id_fk_idx" ON "certificates_of_analysis" USING btree ("tenant_id","plant_id");
--> statement-breakpoint
CREATE INDEX "certificates_of_analysis_dispatch_id_fk_idx" ON "certificates_of_analysis" USING btree ("tenant_id","dispatch_id");
--> statement-breakpoint
CREATE INDEX "certificates_of_analysis_order_id_fk_idx" ON "certificates_of_analysis" USING btree ("tenant_id","order_id");
--> statement-breakpoint
CREATE INDEX "certificates_of_analysis_sob_id_fk_idx" ON "certificates_of_analysis" USING btree ("tenant_id","sob_id");
--> statement-breakpoint
CREATE INDEX "certificates_of_analysis_client_id_fk_idx" ON "certificates_of_analysis" USING btree ("tenant_id","client_id");
--> statement-breakpoint
CREATE INDEX "certificates_of_analysis_created" ON "certificates_of_analysis" USING btree ("tenant_id","created_at");
--> statement-breakpoint
CREATE TRIGGER "certificates_of_analysis_updated_at" BEFORE UPDATE ON "certificates_of_analysis" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "certificates_of_analysis" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "certificates_of_analysis" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "certificates_of_analysis" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- The certificate's statuses (documents.status follows them: 0201)
INSERT INTO "meta"."doc_type_statuses" (doc_type, status) VALUES ('COA', 'completed'), ('COA', 'cancelled')
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- Its rights as the dispatch's (the old team's screen checked no right): who sees dispatches sees certificates, who
-- makes them makes certificates, who edits them edits certificates, who cancels them cancels certificates. Taken off
-- on the Roles screen where not wanted
UPDATE "roles" SET "permissions" = (
  SELECT array_agg(DISTINCT p ORDER BY p) FROM unnest("permissions" || (
    SELECT coalesce(array_agg(r.coa), '{}'::text[]) FROM (VALUES ('dispatch_read', 'coa_read'), ('dispatch_create', 'coa_create'), ('dispatch_update', 'coa_update'), ('dispatch_delete', 'coa_delete')) AS r(dispatch, coa)
    WHERE r.dispatch = any("roles"."permissions")
  )) AS p
), "updated_at" = now()
WHERE "permissions" && ARRAY['dispatch_read', 'dispatch_create', 'dispatch_update', 'dispatch_delete']::text[]
  AND NOT ("permissions" @> (
    SELECT array_agg(r.coa) FROM (VALUES ('dispatch_read', 'coa_read'), ('dispatch_create', 'coa_create'), ('dispatch_update', 'coa_update'), ('dispatch_delete', 'coa_delete')) AS r(dispatch, coa)
    WHERE r.dispatch = any("roles"."permissions")
  ));
