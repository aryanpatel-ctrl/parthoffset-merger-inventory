-- Row-level security for the Job Sheets and Job Cards (same policy as 0001_tenant_isolation).
ALTER TABLE "job_sheets" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_sheets" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_sheets"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "job_sheet_rows" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_sheet_rows" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_sheet_rows"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "job_sheet_batches" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_sheet_batches" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_sheet_batches"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "job_cards" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_cards" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_cards"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "job_card_increases" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_card_increases" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_card_increases"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
-- A planned batch the order drops is cleared by the Job Sheet's quantity hook in the same transaction: checked at commit
ALTER TABLE "job_sheet_batches" ALTER CONSTRAINT "job_sheet_batches_batch_fk" DEFERRABLE INITIALLY DEFERRED;
