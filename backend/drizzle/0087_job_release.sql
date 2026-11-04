CREATE TABLE "job_card_operations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"release_id" uuid NOT NULL,
	"baseline_seq" integer NOT NULL,
	"live_seq" integer NOT NULL,
	"operation" text NOT NULL,
	"side" text,
	"pass_no" integer DEFAULT 1 NOT NULL,
	"colours" integer,
	"sob_id" uuid,
	"required" boolean DEFAULT false NOT NULL,
	"routing_step_seq" integer NOT NULL,
	"baseline_machine_id" uuid,
	"machine_id" uuid,
	"outside" boolean DEFAULT false NOT NULL,
	"supplier_id" uuid,
	"may_run_outside" boolean DEFAULT false NOT NULL,
	"unit_in" text NOT NULL,
	"unit_out" text NOT NULL,
	"planned_in" numeric(14, 3) NOT NULL,
	"allowance" numeric(14, 3) DEFAULT '0' NOT NULL,
	"planned_out" numeric(14, 3) NOT NULL,
	"setup_minutes" numeric(10, 2),
	"run_minutes" numeric(10, 2),
	"tool_steps" text[] DEFAULT '{}'::text[] NOT NULL,
	"estimates" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" text DEFAULT 'planned' NOT NULL,
	CONSTRAINT "job_card_operations_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "job_card_operations_status" CHECK ("job_card_operations"."status" in ('planned', 'in_progress', 'done', 'skipped')),
	CONSTRAINT "job_card_operations_side" CHECK ("job_card_operations"."side" is null or "job_card_operations"."side" in ('front', 'back'))
);
--> statement-breakpoint
CREATE TABLE "job_card_releases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"checks" jsonb NOT NULL,
	"warning_reason" text,
	"released_by" uuid,
	"released_at" timestamp with time zone DEFAULT now() NOT NULL,
	"unreleased_by" uuid,
	"unreleased_at" timestamp with time zone,
	"unrelease_reason" text,
	CONSTRAINT "job_card_releases_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "job_card_operations" ADD CONSTRAINT "job_card_operations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_operations" ADD CONSTRAINT "job_card_operations_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_operations" ADD CONSTRAINT "job_card_operations_release_fk" FOREIGN KEY ("tenant_id","release_id") REFERENCES "public"."job_card_releases"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_operations" ADD CONSTRAINT "job_card_operations_sob_fk" FOREIGN KEY ("tenant_id","sob_id") REFERENCES "public"."sales_order_bookings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_operations" ADD CONSTRAINT "job_card_operations_machine_fk" FOREIGN KEY ("tenant_id","machine_id") REFERENCES "public"."machines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_operations" ADD CONSTRAINT "job_card_operations_baseline_machine_fk" FOREIGN KEY ("tenant_id","baseline_machine_id") REFERENCES "public"."machines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_operations" ADD CONSTRAINT "job_card_operations_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_releases" ADD CONSTRAINT "job_card_releases_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_releases" ADD CONSTRAINT "job_card_releases_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_releases" ADD CONSTRAINT "job_card_releases_by_fk" FOREIGN KEY ("tenant_id","released_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_releases" ADD CONSTRAINT "job_card_releases_unreleased_by_fk" FOREIGN KEY ("tenant_id","unreleased_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "job_card_operations_seq" ON "job_card_operations" USING btree ("card_id","baseline_seq");--> statement-breakpoint
CREATE INDEX "job_card_operations_card" ON "job_card_operations" USING btree ("tenant_id","card_id");--> statement-breakpoint
CREATE INDEX "job_card_releases_card" ON "job_card_releases" USING btree ("tenant_id","card_id");--> statement-breakpoint
-- Row-level security for the new tables (same policy as 0001_tenant_isolation)
ALTER TABLE "job_card_releases" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_card_releases" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_card_releases"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "job_card_operations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_card_operations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_card_operations"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);
