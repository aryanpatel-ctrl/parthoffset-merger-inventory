-- Owner 2026-11-21: nothing given by a role's name. What the screens allowed to a role named "Admin" or "Designer"
-- becomes a right of its own, held by the roles that had it, so nothing changes on the day:
--   completedOrder_edit   change a completed SOB or ArtWork (was: a role named like "admin")
--   completedStep_edit    change a completed plate, die, foils or emboss step (was: a role named Admin or Designer)
--   designer_chooseAny    choose any designer (was: everyone but a role named Designer, who chose only themselves)
UPDATE "roles" SET "permissions" = array(SELECT DISTINCT unnest("permissions" || array['completedOrder_edit', 'completedStep_edit']::text[]))
  WHERE lower("name") LIKE '%admin%' AND lower(replace("name", ' ', '')) <> 'superadmin';--> statement-breakpoint
UPDATE "roles" SET "permissions" = array(SELECT DISTINCT unnest("permissions" || array['completedStep_edit']::text[]))
  WHERE lower(trim("name")) = 'designer';--> statement-breakpoint
UPDATE "roles" SET "permissions" = array(SELECT DISTINCT unnest("permissions" || array['designer_chooseAny']::text[]))
  WHERE lower(trim("name")) <> 'designer' AND lower(replace("name", ' ', '')) <> 'superadmin';
