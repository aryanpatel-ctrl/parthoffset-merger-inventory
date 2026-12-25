-- Job work takes store material straight from the store (owner 2026-12-25): an operation placed at a job worker has no
-- material issue; its challan sends the sheets and, from the store, the material that goes with them (ERPNext: Send to
-- Subcontractor from the source warehouse). A job work line's source may now be the store
ALTER TABLE "job_work_order_materials" DROP CONSTRAINT "job_work_order_materials_source";
--> statement-breakpoint
ALTER TABLE "job_work_order_materials" ADD CONSTRAINT "job_work_order_materials_source" CHECK ("source" in ('wip', 'floor', 'store'));
