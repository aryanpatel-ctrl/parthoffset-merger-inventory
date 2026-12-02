-- The role that holds every right is told by a flag on the role, never by its name (audit 2026-11-23, BACKEND-SHARED-17;
-- SAP: the SAP_ALL profile, ERPNext: the Administrator): a data move or a direct edit that spells the name another way
-- no longer takes every right away. Each company's Super Admin role is given the flag; a company has one such role.
ALTER TABLE "roles" ADD COLUMN "all_rights" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
UPDATE "roles" SET "all_rights" = true, "updated_at" = now() WHERE "name" = 'Super Admin';
--> statement-breakpoint
CREATE UNIQUE INDEX "roles_tenant_all_rights" ON "roles" USING btree ("tenant_id") WHERE "all_rights";
