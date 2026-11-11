CREATE TABLE "mrp_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"action" text NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"shortage" numeric(18, 3) NOT NULL,
	"uom" text NOT NULL,
	"from_place" text,
	"required_by" date,
	"order_by" date,
	"why" text NOT NULL,
	"demand" jsonb NOT NULL,
	"supply" jsonb NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"prq_id" uuid,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	CONSTRAINT "mrp_proposals_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "mrp_proposals_action" CHECK ("mrp_proposals"."action" in ('covered', 'transfer', 'wait_supply', 'wait_approval', 'expedite', 'buy')),
	CONSTRAINT "mrp_proposals_status" CHECK ("mrp_proposals"."status" in ('open', 'requisitioned', 'dismissed', 'superseded'))
);
--> statement-breakpoint
CREATE TABLE "mrp_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"materials" integer NOT NULL,
	"ran_by" uuid,
	"ran_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mrp_runs_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "mrp_runs_kind" CHECK ("mrp_runs"."kind" in ('manual', 'nightly'))
);
--> statement-breakpoint
ALTER TABLE "mrp_proposals" ADD CONSTRAINT "mrp_proposals_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mrp_proposals" ADD CONSTRAINT "mrp_proposals_run_fk" FOREIGN KEY ("tenant_id","run_id") REFERENCES "public"."mrp_runs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mrp_proposals" ADD CONSTRAINT "mrp_proposals_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mrp_proposals" ADD CONSTRAINT "mrp_proposals_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mrp_runs" ADD CONSTRAINT "mrp_runs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mrp_runs" ADD CONSTRAINT "mrp_runs_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mrp_proposals_run" ON "mrp_proposals" USING btree ("tenant_id","run_id");--> statement-breakpoint
CREATE INDEX "mrp_proposals_open" ON "mrp_proposals" USING btree ("tenant_id","company_id","status");--> statement-breakpoint
CREATE INDEX "mrp_runs_company" ON "mrp_runs" USING btree ("tenant_id","company_id","ran_at");--> statement-breakpoint
ALTER TABLE "mrp_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mrp_runs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "mrp_runs" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "mrp_proposals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mrp_proposals" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "mrp_proposals" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
