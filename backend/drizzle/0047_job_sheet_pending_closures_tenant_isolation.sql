-- Row-level security for pending quantities closed by hand (same policy as 0001_tenant_isolation).
ALTER TABLE "job_sheet_pending_closures" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_sheet_pending_closures" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_sheet_pending_closures"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);
