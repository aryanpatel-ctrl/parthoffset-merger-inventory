-- The Tool master holds plates too (owner 2026-11-19: a process needs its tools: die, plate, emboss block …)
ALTER TABLE "tools" DROP CONSTRAINT "tools_kind";--> statement-breakpoint
ALTER TABLE "tools" ADD CONSTRAINT "tools_kind" CHECK ("tools"."kind" in ('printing_plate', 'coating_plate', 'offset_die', 'emboss_block', 'foils_block'));
