-- A machine's department is only its link to Master › Department (audit 2026-11-23, SCHEMA-09): the name copied onto the
-- machine went stale when the department was renamed. A machine with a copied name and no link yet is linked by that
-- name (spaces and case aside); a name the master does not have is added to it inactive, so the machine keeps it and new
-- machines are not offered it. Then the copied name goes.
INSERT INTO "departments" ("tenant_id", "name", "status")
  SELECT DISTINCT ON (m.tenant_id, lower(trim(m.department))) m.tenant_id, trim(m.department), 0 FROM "machines" m
  WHERE m.department_id IS NULL AND nullif(trim(m.department), '') IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM "departments" d WHERE d.tenant_id = m.tenant_id AND lower(d.name) = lower(trim(m.department)))
  ORDER BY m.tenant_id, lower(trim(m.department)), m.created_at
  ON CONFLICT DO NOTHING;
--> statement-breakpoint
UPDATE "machines" m SET "department_id" = d.id, "updated_at" = now() FROM "departments" d
  WHERE m.department_id IS NULL AND nullif(trim(m.department), '') IS NOT NULL
    AND d.tenant_id = m.tenant_id AND lower(d.name) = lower(trim(m.department));
--> statement-breakpoint
ALTER TABLE "machines" DROP COLUMN "department";
