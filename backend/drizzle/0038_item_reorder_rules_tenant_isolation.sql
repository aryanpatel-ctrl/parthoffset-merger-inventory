-- Row-level security for the reorder levels (same policy as 0001_tenant_isolation).
ALTER TABLE "item_reorder_rules" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "item_reorder_rules" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "item_reorder_rules"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);
