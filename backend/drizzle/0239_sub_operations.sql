-- Sub Operations, as ERPNext (BUILD-PLAN Phase 6; ERPNext: Operation › Sub Operations, Job Card › Sub Operations, Job
-- Card Time Log › Operation):
--   1. operation_sub_operations: a process's sub operations on the Process Master (Operation, Operation Time in minutes,
--      Description), in order; one operation once, never the process itself ("The operation {0} can not add multiple
--      times", "The operation {0} can not be the sub operation"); its Total Operation Time is their sum
--   2. operation_card_sub_operations: an Operation Card made takes its process's sub operations as they are then (ERPNext
--      fills the Job Card's on save when it has none), kept with the card
--   3. operation_card_rows.sub_operation and completed_qty: the sub operation an entry is for and the quantity it
--      completed (ERPNext: the time log's operation and completed qty)
CREATE TABLE "operation_sub_operations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"operation_type_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"sub_operation" text NOT NULL,
	"time_in_mins" numeric(10, 2) DEFAULT 0 NOT NULL,
	"description" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "operation_sub_operations_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "operation_sub_operations_line_no_positive" CHECK ("operation_sub_operations"."line_no" > 0),
	CONSTRAINT "operation_sub_operations_time" CHECK ("operation_sub_operations"."time_in_mins" >= 0),
	CONSTRAINT "operation_sub_operations_description" CHECK ("operation_sub_operations"."description" is null or length("operation_sub_operations"."description") <= 1000)
);
--> statement-breakpoint
ALTER TABLE "operation_sub_operations" ADD CONSTRAINT "operation_sub_operations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "operation_sub_operations" ADD CONSTRAINT "operation_sub_operations_parent_fk" FOREIGN KEY ("tenant_id","operation_type_id") REFERENCES "public"."operation_types"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "operation_sub_operations" ADD CONSTRAINT "operation_sub_operations_sub_operation_fk" FOREIGN KEY ("tenant_id","sub_operation") REFERENCES "public"."operation_types"("tenant_id","code") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "operation_sub_operations_operation_type_id_fk_idx" ON "operation_sub_operations" USING btree ("tenant_id","operation_type_id");
--> statement-breakpoint
CREATE INDEX "operation_sub_operations_sub_operation_fk_idx" ON "operation_sub_operations" USING btree ("tenant_id","sub_operation");
--> statement-breakpoint
CREATE UNIQUE INDEX "operation_sub_operations_once" ON "operation_sub_operations" USING btree ("operation_type_id","sub_operation");
--> statement-breakpoint
CREATE UNIQUE INDEX "operation_sub_operations_line_no" ON "operation_sub_operations" USING btree ("operation_type_id","line_no");
--> statement-breakpoint
CREATE TRIGGER "operation_sub_operations_line_no" BEFORE INSERT ON "operation_sub_operations" FOR EACH ROW EXECUTE FUNCTION "next_line_no"('operation_type_id');
--> statement-breakpoint
CREATE TRIGGER "operation_sub_operations_updated_at" BEFORE UPDATE ON "operation_sub_operations" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "operation_sub_operations" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "operation_sub_operations" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "operation_sub_operations" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- A process is not its own sub operation (ERPNext: "The operation {0} can not be the sub operation")
CREATE FUNCTION "sub_operation_not_itself"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.operation_types t WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.operation_type_id AND t.code = NEW.sub_operation) THEN
    RAISE EXCEPTION 'The operation % can not be the sub operation', NEW.sub_operation USING ERRCODE = 'check_violation', TABLE = 'operation_sub_operations';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "operation_sub_operations_not_itself" BEFORE INSERT OR UPDATE OF "sub_operation", "operation_type_id" ON "operation_sub_operations" FOR EACH ROW EXECUTE FUNCTION "sub_operation_not_itself"();
--> statement-breakpoint
CREATE TABLE "operation_card_sub_operations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"sub_operation" text NOT NULL,
	"time_in_mins" numeric(10, 2) DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "operation_card_sub_operations_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "operation_card_sub_operations_line_no_positive" CHECK ("operation_card_sub_operations"."line_no" > 0)
);
--> statement-breakpoint
ALTER TABLE "operation_card_sub_operations" ADD CONSTRAINT "operation_card_sub_operations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "operation_card_sub_operations" ADD CONSTRAINT "operation_card_sub_operations_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."operation_cards"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "operation_card_sub_operations" ADD CONSTRAINT "operation_card_sub_operations_sub_operation_fk" FOREIGN KEY ("tenant_id","sub_operation") REFERENCES "public"."operation_types"("tenant_id","code") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "operation_card_sub_operations_card_id_fk_idx" ON "operation_card_sub_operations" USING btree ("tenant_id","card_id");
--> statement-breakpoint
CREATE INDEX "operation_card_sub_operations_sub_operation_fk_idx" ON "operation_card_sub_operations" USING btree ("tenant_id","sub_operation");
--> statement-breakpoint
CREATE UNIQUE INDEX "operation_card_sub_operations_once" ON "operation_card_sub_operations" USING btree ("card_id","sub_operation");
--> statement-breakpoint
CREATE UNIQUE INDEX "operation_card_sub_operations_line_no" ON "operation_card_sub_operations" USING btree ("card_id","line_no");
--> statement-breakpoint
CREATE TRIGGER "operation_card_sub_operations_line_no" BEFORE INSERT ON "operation_card_sub_operations" FOR EACH ROW EXECUTE FUNCTION "next_line_no"('card_id');
--> statement-breakpoint
ALTER TABLE "operation_card_sub_operations" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "operation_card_sub_operations" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "operation_card_sub_operations" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- A card made takes its process's sub operations as they are then (ERPNext's set_sub_operations)
CREATE FUNCTION "operation_card_takes_sub_operations"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.operation_card_sub_operations (tenant_id, card_id, line_no, sub_operation, time_in_mins)
    SELECT NEW.tenant_id, NEW.id, s.line_no, s.sub_operation, s.time_in_mins
    FROM public.operation_sub_operations s JOIN public.operation_types t ON t.tenant_id = s.tenant_id AND t.id = s.operation_type_id
    WHERE t.tenant_id = NEW.tenant_id AND t.code = NEW.operation;
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "operation_cards_sub_operations" AFTER INSERT ON "operation_cards" FOR EACH ROW EXECUTE FUNCTION "operation_card_takes_sub_operations"();
--> statement-breakpoint
ALTER TABLE "operation_card_rows" ADD COLUMN "sub_operation" text;
--> statement-breakpoint
ALTER TABLE "operation_card_rows" ADD COLUMN "completed_qty" numeric(14, 3);
--> statement-breakpoint
ALTER TABLE "operation_card_rows" ADD CONSTRAINT "operation_card_rows_sub_operation_fk" FOREIGN KEY ("tenant_id","sub_operation") REFERENCES "public"."operation_types"("tenant_id","code") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "operation_card_rows_sub_operation_fk_idx" ON "operation_card_rows" USING btree ("tenant_id","sub_operation");
--> statement-breakpoint
ALTER TABLE "operation_card_rows" ADD CONSTRAINT "operation_card_rows_sub_operation_qty" CHECK (("sub_operation" is null) = ("completed_qty" is null) and ("completed_qty" is null or "completed_qty" >= 0));
