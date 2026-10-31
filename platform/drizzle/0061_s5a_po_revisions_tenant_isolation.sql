-- Row-level security for the PO versions sent to suppliers (S5a; same policy as 0001_tenant_isolation).
ALTER TABLE "po_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "po_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "po_versions"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);
