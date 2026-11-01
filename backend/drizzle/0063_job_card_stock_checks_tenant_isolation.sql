-- Row-level security for a Job Card's stock checks (same policy as 0001_tenant_isolation).
ALTER TABLE "job_card_stock_checks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_card_stock_checks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_card_stock_checks"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);
