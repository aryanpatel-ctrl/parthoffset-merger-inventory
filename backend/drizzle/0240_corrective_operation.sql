-- Corrective Operation, as ERPNext (BUILD-PLAN Phase 6; ERPNext: Operation › Is Corrective Operation, Job Card › For
-- Operation): a process ticked Is Corrective Operation may rework another step on a corrective Operation Card (the step's
-- own process always may, as before); the card keeps For Operation, the step's process or one of its sub operations
ALTER TABLE "operation_types" ADD COLUMN "is_corrective_operation" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "operation_cards" ADD COLUMN "for_operation" text;
--> statement-breakpoint
ALTER TABLE "operation_cards" ADD CONSTRAINT "operation_cards_for_operation_fk" FOREIGN KEY ("tenant_id","for_operation") REFERENCES "public"."operation_types"("tenant_id","code") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "operation_cards_for_operation_fk_idx" ON "operation_cards" USING btree ("tenant_id","for_operation");
--> statement-breakpoint
ALTER TABLE "operation_cards" ADD CONSTRAINT "operation_cards_for_operation_corrective" CHECK ("for_operation" is null or "kind" = 'corrective');
