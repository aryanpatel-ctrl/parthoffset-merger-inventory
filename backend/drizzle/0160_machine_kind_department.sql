-- Owner 2026-11-21: nothing decided from a typed name.
--   machines.place_kind     a real machine, a factory work area, or a job worker's place (was told apart by the
--                           machine_type text "Work Area" / "Job Worker")
--   machines.department_id  its department from the Department master (was a typed name)
--   the coating "No" (a pseudo-option the order form hid by its name) made inactive: an order keeps it if it had it
ALTER TABLE "machines" ADD COLUMN "place_kind" text DEFAULT 'machine' NOT NULL;--> statement-breakpoint
ALTER TABLE "machines" ADD CONSTRAINT "machines_place_kind" CHECK ("place_kind" in ('machine', 'work_area', 'job_worker'));--> statement-breakpoint
UPDATE "machines" SET "place_kind" = CASE WHEN "outside" OR lower(coalesce("machine_type", '')) = 'job worker' THEN 'job_worker'
  WHEN lower(coalesce("machine_type", '')) = 'work area' THEN 'work_area' ELSE 'machine' END;--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "department_id" uuid;--> statement-breakpoint
ALTER TABLE "machines" ADD CONSTRAINT "machines_department_fk" FOREIGN KEY ("tenant_id", "department_id") REFERENCES "departments"("tenant_id", "id");--> statement-breakpoint
UPDATE "machines" m SET "department_id" = d.id FROM "departments" d
  WHERE d.tenant_id = m.tenant_id AND m.department IS NOT NULL AND lower(trim(d.name)) = lower(trim(m.department));--> statement-breakpoint
UPDATE "process_options" SET "status" = 0 WHERE "kind" = 'coating' AND lower(trim("name")) = 'no';
