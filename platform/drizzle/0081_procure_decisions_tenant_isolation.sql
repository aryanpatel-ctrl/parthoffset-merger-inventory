-- Row-level security for the suppliers' requests to extend a quote's validity (same policy as 0001_tenant_isolation).
ALTER TABLE "quote_extension_requests" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "quote_extension_requests" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "quote_extension_requests"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);
