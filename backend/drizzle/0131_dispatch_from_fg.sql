-- Manufacturing rebuild F7 (backend/docs/manufacturing-erp-flow.md): a dispatch takes its pieces out of the finished
-- goods store (ERPNext: Delivery Note), the order's usable lots, as one delivery material document
ALTER TABLE "dispatches" ADD COLUMN "material_doc_id" uuid;--> statement-breakpoint
-- The current app's "complete" Job Card is gone: a job the move brought finished is completed, as a job whose final
-- receipt is in (its pieces still to go come as opening finished goods stock: FinishedGoodsOpeningService)
UPDATE "documents" SET "status" = 'completed', "updated_at" = now() WHERE "doc_type" = 'JC' AND "status" = 'complete';
