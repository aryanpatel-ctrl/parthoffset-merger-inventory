ALTER TABLE "material_requisitions" ADD COLUMN "system_demand" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "documents" SET "status" = 'approved' WHERE "doc_type" = 'JMD' AND "status" = 'open';
