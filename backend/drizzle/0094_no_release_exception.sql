DELETE FROM "settings" WHERE "key" = 'manufacturing.release.material_short';--> statement-breakpoint
UPDATE "roles" SET "permissions" = array_remove("permissions", 'jobcardgenerate_release_short') WHERE 'jobcardgenerate_release_short' = ANY("permissions");
