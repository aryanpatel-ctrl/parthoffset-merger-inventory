-- Manufacturing scheduling (owner 2026-12-24; the 40-page PDF "Job sheet to shop floor" pages 6, 20, 22, 25): a work
-- order Ready to schedule has each process order placed once: on an in-house machine, a day and a shift (setup time
-- plus input / machine speed, inside the shift, never over another slot of the machine), by hand on a day and a shift
-- (an operation no machine does), or at a job worker with its send and return dates. A registered tool the operation
-- uses (plates for printing, the die for die cutting, a block for foil or emboss) is reserved for the slot's time;
-- one tool never holds two slots at once. Placed = assigned; a slot taken off, or its work order sent back, is cancelled
CREATE TABLE "schedule_slots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"wo_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"mode" text NOT NULL,
	"machine_id" uuid,
	"shift_id" uuid,
	"slot_date" date,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"minutes" integer,
	"send_date" date,
	"return_date" date,
	"status" text DEFAULT 'assigned' NOT NULL,
	"cancel_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "schedule_slots_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "schedule_slots_mode" CHECK ("schedule_slots"."mode" in ('machine', 'manual', 'outside') and "schedule_slots"."status" in ('assigned', 'cancelled')),
	CONSTRAINT "schedule_slots_fields" CHECK (
		("schedule_slots"."mode" = 'machine' and "schedule_slots"."machine_id" is not null and "schedule_slots"."shift_id" is not null and "schedule_slots"."slot_date" is not null and "schedule_slots"."starts_at" is not null and "schedule_slots"."ends_at" > "schedule_slots"."starts_at" and "schedule_slots"."minutes" > 0)
		or ("schedule_slots"."mode" = 'manual' and "schedule_slots"."shift_id" is not null and "schedule_slots"."slot_date" is not null and "schedule_slots"."starts_at" is not null and "schedule_slots"."ends_at" > "schedule_slots"."starts_at")
		or ("schedule_slots"."mode" = 'outside' and "schedule_slots"."machine_id" is not null and "schedule_slots"."send_date" is not null and "schedule_slots"."return_date" >= "schedule_slots"."send_date")),
	CONSTRAINT "schedule_slots_reason" CHECK ("schedule_slots"."cancel_reason" is null or length("schedule_slots"."cancel_reason") <= 500)
);
--> statement-breakpoint
CREATE TABLE "tool_reservations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"tool_id" uuid NOT NULL,
	"slot_id" uuid NOT NULL,
	"wo_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tool_reservations_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "tool_reservations_window" CHECK ("tool_reservations"."ends_at" > "tool_reservations"."starts_at" and "tool_reservations"."status" in ('active', 'released'))
);
--> statement-breakpoint
ALTER TABLE "schedule_slots" ADD CONSTRAINT "schedule_slots_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "schedule_slots" ADD CONSTRAINT "schedule_slots_wo_fk" FOREIGN KEY ("tenant_id","wo_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "schedule_slots" ADD CONSTRAINT "schedule_slots_machine_fk" FOREIGN KEY ("tenant_id","machine_id") REFERENCES "public"."machines"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "schedule_slots" ADD CONSTRAINT "schedule_slots_shift_fk" FOREIGN KEY ("tenant_id","shift_id") REFERENCES "public"."shifts"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "tool_reservations" ADD CONSTRAINT "tool_reservations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "tool_reservations" ADD CONSTRAINT "tool_reservations_tool_fk" FOREIGN KEY ("tenant_id","tool_id") REFERENCES "public"."tools"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "tool_reservations" ADD CONSTRAINT "tool_reservations_slot_fk" FOREIGN KEY ("tenant_id","slot_id") REFERENCES "public"."schedule_slots"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "tool_reservations" ADD CONSTRAINT "tool_reservations_wo_fk" FOREIGN KEY ("tenant_id","wo_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "schedule_slots_one_live" ON "schedule_slots" USING btree ("wo_id","seq") WHERE "schedule_slots"."status" = 'assigned';
--> statement-breakpoint
CREATE INDEX "schedule_slots_wo_fk_idx" ON "schedule_slots" USING btree ("tenant_id","wo_id");
--> statement-breakpoint
CREATE INDEX "schedule_slots_machine_fk_idx" ON "schedule_slots" USING btree ("tenant_id","machine_id");
--> statement-breakpoint
CREATE INDEX "schedule_slots_shift_fk_idx" ON "schedule_slots" USING btree ("tenant_id","shift_id");
--> statement-breakpoint
CREATE INDEX "schedule_slots_machine_time" ON "schedule_slots" USING btree ("machine_id","starts_at") WHERE "schedule_slots"."status" = 'assigned';
--> statement-breakpoint
CREATE INDEX "tool_reservations_tool_fk_idx" ON "tool_reservations" USING btree ("tenant_id","tool_id");
--> statement-breakpoint
CREATE INDEX "tool_reservations_slot_fk_idx" ON "tool_reservations" USING btree ("tenant_id","slot_id");
--> statement-breakpoint
CREATE INDEX "tool_reservations_wo_fk_idx" ON "tool_reservations" USING btree ("tenant_id","wo_id");
--> statement-breakpoint
CREATE TRIGGER "schedule_slots_updated_at" BEFORE UPDATE ON "schedule_slots" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "schedule_slots" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "schedule_slots" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "schedule_slots" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "tool_reservations" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "tool_reservations" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "tool_reservations" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
