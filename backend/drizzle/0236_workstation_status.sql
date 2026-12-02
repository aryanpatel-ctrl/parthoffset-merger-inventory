-- Production Planning Phase 2 (owner 2026-12-01; ERPNext: Workstation › Description, Status, Working Hours › Enabled):
--   machines.description       the workstation's description
--   machines.floor_status      a status set by hand: Problem, Maintenance or Setup (none: worked out from its cards:
--                              Production while one runs, Idle while one is paused, Off otherwise). Maintenance and
--                              Problem block a Start and a booking on it, as downtime does
--   machine_working_hours.enabled  a working-hours row left in the table but not used (ERPNext: Enabled; it used them
--                              all regardless, bug B11)
ALTER TABLE "machines" ADD COLUMN IF NOT EXISTS "description" text;
--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN IF NOT EXISTS "floor_status" text;
--> statement-breakpoint
ALTER TABLE "machines" DROP CONSTRAINT IF EXISTS "machines_floor_status";
--> statement-breakpoint
ALTER TABLE "machines" ADD CONSTRAINT "machines_floor_status" CHECK ("machines"."floor_status" is null or "machines"."floor_status" in ('Problem', 'Maintenance', 'Setup'));
--> statement-breakpoint
ALTER TABLE "machine_working_hours" ADD COLUMN IF NOT EXISTS "enabled" boolean DEFAULT true NOT NULL;
