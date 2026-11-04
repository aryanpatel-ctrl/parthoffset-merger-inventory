ALTER TABLE "job_card_operations" ADD COLUMN "planned_day" date;--> statement-breakpoint
ALTER TABLE "job_card_operations" ADD COLUMN "planned_shift_id" uuid;--> statement-breakpoint
ALTER TABLE "job_card_operations" ADD CONSTRAINT "job_card_operations_shift_fk" FOREIGN KEY ("tenant_id","planned_shift_id") REFERENCES "public"."shifts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_card_operations_schedule" ON "job_card_operations" USING btree ("tenant_id","machine_id","planned_day");