-- Row-level security for the suppliers' quote links (same policy as 0001_tenant_isolation).
ALTER TABLE "rfq_supplier_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "rfq_supplier_links" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "rfq_supplier_links"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);
