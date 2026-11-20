-- Production Planning (owner 2026-11-19): a Job Card's own operations (its routing copied, in the planner's order,
-- with a machine, operator and tools each), the process an entered material is for, and the planned operator and tools
-- frozen on each Operation Card
CREATE TABLE "job_card_plan_steps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"operation" text NOT NULL,
	"sob_id" uuid,
	"required" boolean DEFAULT false NOT NULL,
	"added" boolean DEFAULT false NOT NULL,
	"may_run_outside" boolean DEFAULT false NOT NULL,
	"machine_id" uuid,
	"operator_id" uuid,
	"tool_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_card_plan_steps_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "job_card_plan_steps_seq_positive" CHECK ("job_card_plan_steps"."seq" > 0)
);--> statement-breakpoint
ALTER TABLE "job_card_plan_steps" ADD CONSTRAINT "job_card_plan_steps_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_plan_steps" ADD CONSTRAINT "job_card_plan_steps_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_plan_steps" ADD CONSTRAINT "job_card_plan_steps_sob_fk" FOREIGN KEY ("tenant_id","sob_id") REFERENCES "public"."sales_order_bookings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_plan_steps" ADD CONSTRAINT "job_card_plan_steps_machine_fk" FOREIGN KEY ("tenant_id","machine_id") REFERENCES "public"."machines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_plan_steps" ADD CONSTRAINT "job_card_plan_steps_operator_fk" FOREIGN KEY ("tenant_id","operator_id") REFERENCES "public"."floor_people"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "job_card_plan_steps_seq" ON "job_card_plan_steps" USING btree ("card_id","seq");--> statement-breakpoint
CREATE INDEX "job_card_plan_steps_card" ON "job_card_plan_steps" USING btree ("tenant_id","card_id");--> statement-breakpoint
ALTER TABLE "job_card_plan_steps" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_card_plan_steps" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_card_plan_steps" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "job_card_materials" ADD COLUMN "operation" text;--> statement-breakpoint
ALTER TABLE "operation_cards" ADD COLUMN "planned_operator_id" uuid;--> statement-breakpoint
ALTER TABLE "operation_cards" ADD COLUMN "tool_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "operation_cards" ADD CONSTRAINT "operation_cards_planned_operator_fk" FOREIGN KEY ("tenant_id","planned_operator_id") REFERENCES "public"."floor_people"("tenant_id","id") ON DELETE no action ON UPDATE no action;
