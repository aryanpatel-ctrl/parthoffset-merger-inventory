-- Row-level security for the data move's id map and runs (same policy as 0001_tenant_isolation).
ALTER TABLE "data_move_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "data_move_runs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "data_move_runs"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "data_move_ids" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "data_move_ids" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "data_move_ids"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);
