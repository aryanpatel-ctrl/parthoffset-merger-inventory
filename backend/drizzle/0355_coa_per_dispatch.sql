-- A Certificate of Analysis per dispatch (the old team's change of 2026-12-24): the same SOB, product and batch sent on
-- two challans has a certificate for each (it was one per SOB, product and batch, so the second challan's product never
-- came up for its own). One made from the SOB before it goes stays one per SOB, product and batch.
DROP INDEX "certificates_of_analysis_once";
--> statement-breakpoint
CREATE UNIQUE INDEX "certificates_of_analysis_once" ON "certificates_of_analysis" USING btree ("tenant_id","sob_id",lower("product_name"),lower("batch_no"),coalesce("dispatch_id", '00000000-0000-0000-0000-000000000000'::uuid)) WHERE "certificates_of_analysis"."cancelled_at" is null;
