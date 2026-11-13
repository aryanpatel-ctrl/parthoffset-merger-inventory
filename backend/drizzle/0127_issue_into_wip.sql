-- Manufacturing rebuild F3 (backend/docs/manufacturing-erp-flow.md): an issue to a job goes into its work in process
-- (issue_to_job); each lot of an issue slip keeps the WIP it went to, so a return takes it back out of there
ALTER TABLE "material_issue_lots" ADD COLUMN "wip_location_id" uuid;--> statement-breakpoint
ALTER TABLE "material_issue_lots" ADD CONSTRAINT "material_issue_lots_wip_fk" FOREIGN KEY ("tenant_id","wip_location_id") REFERENCES "public"."storage_locations"("tenant_id","id") ON DELETE no action ON UPDATE no action;
