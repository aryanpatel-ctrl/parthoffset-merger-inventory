-- Spot UV's film (owner 2026-11-26: "Spot UV — film"): a tool kept in the Tool master, chosen on Production Planning; no
-- pre-press step makes it (a kept tool), so it is a tool kind and a need of a process, not a process step
ALTER TABLE "tools" DROP CONSTRAINT "tools_kind";
--> statement-breakpoint
ALTER TABLE "tools" ADD CONSTRAINT "tools_kind" CHECK ("kind" in ('printing_plate', 'coating_plate', 'offset_die', 'emboss_block', 'foils_block', 'spot_uv_film'));
--> statement-breakpoint
ALTER TABLE "operation_requirements" DROP CONSTRAINT "operation_requirements_tools";
--> statement-breakpoint
ALTER TABLE "operation_requirements" ADD CONSTRAINT "operation_requirements_tools" CHECK ("tools" <@ array['printing_plate', 'coating_plate', 'die_drawing', 'foils', 'emboss', 'spot_uv_film']::text[]);
