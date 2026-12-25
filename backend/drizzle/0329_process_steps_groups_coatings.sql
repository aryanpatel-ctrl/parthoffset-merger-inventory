-- Process Approval fixes (owner 2026-12-24: "make that perfect working"), as the old team's app works:
-- * one foils or emboss entry made of several Job Sheets' steps (the old selectedEmbossIds / selectedFoilIds, with
--   their *_child records): group_id is the entry's main step; its other steps follow its vendor, designer, mode and
--   status. Null: a step on its own
-- * the designer may change a die drawing's decision on the same round until it is approved (the old team's designer
--   action from Need Corrections or Rejected): a round keeps every decision, the latest counts
-- * a coating plate step per coating that needs its own plate (the old team's Drip Off / UV Matte records, each with its
--   own vendor and status): coating_id is that coating (Master › Process Options). Older steps have none
ALTER TABLE "process_steps" ADD COLUMN "group_id" uuid;
--> statement-breakpoint
ALTER TABLE "process_steps" ADD COLUMN "coating_id" uuid;
--> statement-breakpoint
ALTER TABLE "process_steps" ADD CONSTRAINT "process_steps_group_fk" FOREIGN KEY ("tenant_id","group_id") REFERENCES "public"."process_steps"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "process_steps" ADD CONSTRAINT "process_steps_coating_fk" FOREIGN KEY ("tenant_id","coating_id") REFERENCES "public"."process_options"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "process_steps_group_fk_idx" ON "process_steps" USING btree ("tenant_id","group_id");
--> statement-breakpoint
CREATE INDEX "process_steps_coating_fk_idx" ON "process_steps" USING btree ("tenant_id","coating_id");
--> statement-breakpoint
ALTER TABLE "process_steps" ADD CONSTRAINT "process_steps_group_kinds" CHECK ("process_steps"."group_id" is null or "process_steps"."kind" in ('foils', 'emboss'));
--> statement-breakpoint
ALTER TABLE "process_steps" ADD CONSTRAINT "process_steps_coating_kind" CHECK ("process_steps"."coating_id" is null or "process_steps"."kind" = 'coating_plate');
--> statement-breakpoint
DROP INDEX "process_step_reviews_one_per_round";
--> statement-breakpoint
CREATE INDEX "process_step_reviews_round" ON "process_step_reviews" USING btree ("round_id");
