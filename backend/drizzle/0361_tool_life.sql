-- Tool lifecycle (the architecture flow: max impressions, current impressions, Refurbish Required, the next job blocked
-- unless authorised). A tool's uses are counted already (usage_count); now its life: the uses it gives before it is
-- refurbished (none: no limit), where its present life started, and the uses allowed past it by authorisation
ALTER TABLE "tools" ADD COLUMN "max_uses" integer, ADD COLUMN "life_from" integer DEFAULT 0 NOT NULL, ADD COLUMN "life_extra" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "tools" DROP CONSTRAINT "tools_condition";
--> statement-breakpoint
ALTER TABLE "tools" ADD CONSTRAINT "tools_condition" CHECK ("tools"."condition" in ('inspect', 'ready', 'issued', 'damaged', 'refurbish', 'retired'));
--> statement-breakpoint
ALTER TABLE "tools" ADD CONSTRAINT "tools_life" CHECK (("tools"."max_uses" is null or "tools"."max_uses" > 0) and "tools"."life_from" >= 0 and "tools"."life_from" <= "tools"."usage_count" and "tools"."life_extra" >= 0);
--> statement-breakpoint
ALTER TABLE "tool_moves" DROP CONSTRAINT "tool_moves_action";
--> statement-breakpoint
ALTER TABLE "tool_moves" ADD CONSTRAINT "tool_moves_action" CHECK ("tool_moves"."action" in ('registered', 'issue', 'return', 'inspect_ok', 'inspect_damaged', 'repaired', 'retire', 'reinstate', 'life_over', 'refurbished', 'allow_use'));
