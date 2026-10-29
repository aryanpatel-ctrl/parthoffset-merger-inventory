-- Row-level security for MRs (same policy as 0001_tenant_isolation).
ALTER TABLE "material_requisitions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "material_requisitions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "material_requisitions"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "mr_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mr_lines" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "mr_lines"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);
