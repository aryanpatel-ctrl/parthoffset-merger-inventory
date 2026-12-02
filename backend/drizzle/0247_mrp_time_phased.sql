-- Material planning (production-planning BUILD-PLAN Phase 4, 2026-12-01; ERPNext: Item Lead Time, the Material
-- Requirements Planning report):
--   1. material_planning_policies.buffer_days: ERPNext's Buffer Time; MRP's Release Date = the need date − the Purchase
--      Time (lead_time_days) − the Buffer Time. None: 0, as before
--   2. mrp_runs.add_safety_stock: the run's "Add Safety Stock" (on, as every run before)
--   3. mrp_proposals: the figures of each row in ERPNext's columns (Demand Qty, Ad-hoc Qty, Planned Qty, On Hand, Planned
--      Purchase Order, Safety Stock, Required Qty, Min Order Qty, Lead Time). A run now makes one row per need date; the
--      rows already made keep 0, as their figures were not kept (each later run replaces them)

-- 1. Buffer Time
ALTER TABLE "material_planning_policies" ADD COLUMN IF NOT EXISTS "buffer_days" integer;--> statement-breakpoint
ALTER TABLE "material_planning_policies" DROP CONSTRAINT IF EXISTS "material_planning_policies_buffer_days";--> statement-breakpoint
ALTER TABLE "material_planning_policies" ADD CONSTRAINT "material_planning_policies_buffer_days" CHECK (coalesce("material_planning_policies"."buffer_days", 0) between 0 and 365);--> statement-breakpoint

-- 2. Add Safety Stock, per run
ALTER TABLE "mrp_runs" ADD COLUMN IF NOT EXISTS "add_safety_stock" boolean DEFAULT true NOT NULL;--> statement-breakpoint

-- 3. Each row's figures
ALTER TABLE "mrp_proposals" ADD COLUMN IF NOT EXISTS "demand_qty" numeric(18, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "mrp_proposals" ADD COLUMN IF NOT EXISTS "adhoc_qty" numeric(18, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "mrp_proposals" ADD COLUMN IF NOT EXISTS "planned_qty" numeric(18, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "mrp_proposals" ADD COLUMN IF NOT EXISTS "in_hand_qty" numeric(18, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "mrp_proposals" ADD COLUMN IF NOT EXISTS "po_ordered_qty" numeric(18, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "mrp_proposals" ADD COLUMN IF NOT EXISTS "safety_stock" numeric(18, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "mrp_proposals" ADD COLUMN IF NOT EXISTS "required_qty" numeric(18, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "mrp_proposals" ADD COLUMN IF NOT EXISTS "min_order_qty" numeric(18, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "mrp_proposals" ADD COLUMN IF NOT EXISTS "lead_time_days" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "mrp_proposals" DROP CONSTRAINT IF EXISTS "mrp_proposals_figures";--> statement-breakpoint
ALTER TABLE "mrp_proposals" ADD CONSTRAINT "mrp_proposals_figures" CHECK ("mrp_proposals"."demand_qty" >= 0 and "mrp_proposals"."adhoc_qty" >= 0 and "mrp_proposals"."planned_qty" >= 0 and "mrp_proposals"."in_hand_qty" >= 0 and "mrp_proposals"."po_ordered_qty" >= 0 and "mrp_proposals"."safety_stock" >= 0 and "mrp_proposals"."required_qty" >= 0 and "mrp_proposals"."min_order_qty" >= 0 and "mrp_proposals"."lead_time_days" >= 0);
