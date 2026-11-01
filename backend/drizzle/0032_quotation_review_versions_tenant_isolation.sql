-- Row-level security for a quotation review's earlier versions (same policy as 0001_tenant_isolation).
ALTER TABLE "quotation_review_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "quotation_review_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "quotation_review_versions"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);
