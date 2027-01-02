-- Reusable waste (owner 2027-01-01): a process's scrap is counted as two things, reusable waste (bad for the customer,
-- good for a machine's setting) and final scrap (for the scrap yard only). Reusable waste is a stock of sheets kept by
-- the process that made it: the Make Ready of any process ticked in the Process Master may use it, of its own job or of
-- another job on the same sheet and board; what is left stays for the next job, or is moved to final scrap with why
ALTER TABLE "operation_types" ADD COLUMN "make_ready_reusable" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- As it was until now: only the Make Ready of Die-cut and Pasting
UPDATE "operation_types" SET "make_ready_reusable" = true WHERE "code" IN ('die_cut', 'die_cut_emboss', 'pasting');
--> statement-breakpoint
-- A company made later starts the same way (its built-in processes are made by a trigger on tenants)
CREATE FUNCTION "operation_type_reusable_default"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."is_builtin" AND NEW."code" IN ('die_cut', 'die_cut_emboss', 'pasting') THEN NEW."make_ready_reusable" := true; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER "operation_types_reusable_default" BEFORE INSERT ON "operation_types" FOR EACH ROW EXECUTE FUNCTION "operation_type_reusable_default"();
--> statement-breakpoint
ALTER TABLE "work_order_outputs" ADD COLUMN "scrap_final_qty" integer DEFAULT 0 NOT NULL, ADD COLUMN "scrap_reason_id" uuid, ADD COLUMN "reusable_reason_id" uuid;
--> statement-breakpoint
ALTER TABLE "work_order_outputs" ADD CONSTRAINT "work_order_outputs_scrap_final" CHECK ("work_order_outputs"."scrap_final_qty" >= 0 and "work_order_outputs"."scrap_final_qty" <= "work_order_outputs"."scrap_qty");
--> statement-breakpoint
ALTER TABLE "work_order_outputs" ADD CONSTRAINT "work_order_outputs_scrap_reason_fk" FOREIGN KEY ("tenant_id","scrap_reason_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_outputs" ADD CONSTRAINT "work_order_outputs_reusable_reason_fk" FOREIGN KEY ("tenant_id","reusable_reason_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "work_order_outputs_scrap_reason_fk_idx" ON "work_order_outputs" USING btree ("tenant_id","scrap_reason_id");
--> statement-breakpoint
CREATE INDEX "work_order_outputs_reusable_reason_fk_idx" ON "work_order_outputs" USING btree ("tenant_id","reusable_reason_id");
--> statement-breakpoint
ALTER TABLE "work_order_inspections" ADD COLUMN "sorting_final_qty" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "work_order_inspections" ADD CONSTRAINT "work_order_inspections_sorting_final" CHECK ("work_order_inspections"."sorting_final_qty" >= 0 and "work_order_inspections"."sorting_final_qty" <= "work_order_inspections"."sorting_rejected_qty");
--> statement-breakpoint
ALTER TABLE "work_order_qc_decisions" ADD COLUMN "scrap_final_qty" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "work_order_qc_decisions" ADD CONSTRAINT "work_order_qc_decisions_scrap_final" CHECK ("work_order_qc_decisions"."scrap_final_qty" >= 0 and "work_order_qc_decisions"."scrap_final_qty" <= "work_order_qc_decisions"."scrap_qty");
--> statement-breakpoint
-- A work order already completed, closed, stopped or cancelled: its scrap went to the yard, none of it is reusable stock
UPDATE "work_order_outputs" o SET "scrap_final_qty" = o."scrap_qty" FROM "work_orders" w WHERE w."id" = o."wo_id" AND o."scrap_qty" > 0 AND (w."completed_at" IS NOT NULL OR w."closed_at" IS NOT NULL OR w."stopped_at" IS NOT NULL OR w."cancelled_at" IS NOT NULL);
--> statement-breakpoint
UPDATE "work_order_inspections" i SET "sorting_final_qty" = i."sorting_rejected_qty" FROM "work_orders" w WHERE w."id" = i."wo_id" AND i."sorting_rejected_qty" > 0 AND (w."completed_at" IS NOT NULL OR w."closed_at" IS NOT NULL OR w."stopped_at" IS NOT NULL OR w."cancelled_at" IS NOT NULL);
--> statement-breakpoint
UPDATE "work_order_qc_decisions" q SET "scrap_final_qty" = q."scrap_qty" FROM "work_orders" w WHERE w."id" = q."wo_id" AND q."scrap_qty" > 0 AND (w."completed_at" IS NOT NULL OR w."closed_at" IS NOT NULL OR w."stopped_at" IS NOT NULL OR w."cancelled_at" IS NOT NULL);
--> statement-breakpoint
-- A Make Ready may use another job's reusable waste: the work order it is of (empty: its own)
ALTER TABLE "work_order_make_ready_uses" ADD COLUMN "from_wo_id" uuid;
--> statement-breakpoint
ALTER TABLE "work_order_make_ready_uses" ADD CONSTRAINT "work_order_make_ready_uses_from_wo" CHECK ("work_order_make_ready_uses"."from_wo_id" is null or "work_order_make_ready_uses"."from_seq" is not null);
--> statement-breakpoint
ALTER TABLE "work_order_make_ready_uses" ADD CONSTRAINT "work_order_make_ready_uses_from_wo_fk" FOREIGN KEY ("tenant_id","from_wo_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "work_order_make_ready_uses_from_wo_fk_idx" ON "work_order_make_ready_uses" USING btree ("tenant_id","from_wo_id");
--> statement-breakpoint
-- What a process's reusable waste is, so another job can be offered it: its sheet and board, written when it is first counted
CREATE TABLE "reusable_waste_lots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"wo_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"unit" text NOT NULL,
	"paper_item_id" uuid,
	"paper_name" text,
	"size_key" text,
	"size_words" text,
	"gsm" numeric(8, 2),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reusable_waste_lots_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "reusable_waste_lots_of" UNIQUE("tenant_id","wo_id","seq"),
	CONSTRAINT "reusable_waste_lots_figures" CHECK ("reusable_waste_lots"."seq" > 0 and length("reusable_waste_lots"."unit") between 1 and 40)
);
--> statement-breakpoint
ALTER TABLE "reusable_waste_lots" ADD CONSTRAINT "reusable_waste_lots_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "reusable_waste_lots" ADD CONSTRAINT "reusable_waste_lots_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "reusable_waste_lots" ADD CONSTRAINT "reusable_waste_lots_wo_fk" FOREIGN KEY ("tenant_id","wo_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "reusable_waste_lots" ADD CONSTRAINT "reusable_waste_lots_item_fk" FOREIGN KEY ("tenant_id","paper_item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "reusable_waste_lots_plant_fk_idx" ON "reusable_waste_lots" USING btree ("tenant_id","plant_id");
--> statement-breakpoint
CREATE INDEX "reusable_waste_lots_item_fk_idx" ON "reusable_waste_lots" USING btree ("tenant_id","paper_item_id");
--> statement-breakpoint
ALTER TABLE "reusable_waste_lots" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "reusable_waste_lots" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "reusable_waste_lots" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- What left a process's reusable waste other than into a Make Ready: moved to final scrap (with why), sent with a job
-- work order for the job worker's setting, and what of that came back. Never edited: cancelled with why
CREATE TABLE "reusable_waste_moves" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"wo_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"kind" text NOT NULL,
	"quantity" integer NOT NULL,
	"reason_id" uuid,
	"note" text,
	"job_work_id" uuid,
	"output_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" uuid,
	"cancel_reason" text,
	CONSTRAINT "reusable_waste_moves_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "reusable_waste_moves_figures" CHECK ("reusable_waste_moves"."seq" > 0 and "reusable_waste_moves"."quantity" > 0 and "reusable_waste_moves"."kind" in ('scrap', 'job_work_out', 'job_work_back')
		and (("reusable_waste_moves"."kind" = 'scrap') = ("reusable_waste_moves"."job_work_id" is null))
		and ("reusable_waste_moves"."output_id" is null or "reusable_waste_moves"."kind" = 'job_work_back')
		and ("reusable_waste_moves"."note" is null or length("reusable_waste_moves"."note") <= 500)
		and (("reusable_waste_moves"."cancelled_at" is null) = ("reusable_waste_moves"."cancel_reason" is null)))
);
--> statement-breakpoint
ALTER TABLE "reusable_waste_moves" ADD CONSTRAINT "reusable_waste_moves_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "reusable_waste_moves" ADD CONSTRAINT "reusable_waste_moves_wo_fk" FOREIGN KEY ("tenant_id","wo_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "reusable_waste_moves" ADD CONSTRAINT "reusable_waste_moves_reason_fk" FOREIGN KEY ("tenant_id","reason_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "reusable_waste_moves" ADD CONSTRAINT "reusable_waste_moves_job_work_fk" FOREIGN KEY ("tenant_id","job_work_id") REFERENCES "public"."job_work_orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "reusable_waste_moves" ADD CONSTRAINT "reusable_waste_moves_output_fk" FOREIGN KEY ("tenant_id","output_id") REFERENCES "public"."work_order_outputs"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "reusable_waste_moves_output_fk_idx" ON "reusable_waste_moves" USING btree ("tenant_id","output_id");
--> statement-breakpoint
CREATE INDEX "reusable_waste_moves_wo_fk_idx" ON "reusable_waste_moves" USING btree ("tenant_id","wo_id","seq");
--> statement-breakpoint
CREATE INDEX "reusable_waste_moves_reason_fk_idx" ON "reusable_waste_moves" USING btree ("tenant_id","reason_id");
--> statement-breakpoint
CREATE INDEX "reusable_waste_moves_job_work_fk_idx" ON "reusable_waste_moves" USING btree ("tenant_id","job_work_id");
--> statement-breakpoint
ALTER TABLE "reusable_waste_moves" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "reusable_waste_moves" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "reusable_waste_moves" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
