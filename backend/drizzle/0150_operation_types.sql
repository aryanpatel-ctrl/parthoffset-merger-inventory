-- Process types as a master (owner 2026-11-17: "a new process without a developer"). The 16 built-in operation kinds
-- stay in code; the factory's own are operation_types rows (a sheet's or the pieces' operation). The columns that keep
-- an operation's code no longer check it against the built-in list (the services check it against the tenant's
-- catalogue); a SOB asks the factory's own by their codes (other_operations)
CREATE TABLE "operation_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"label" text NOT NULL,
	"stage" text NOT NULL,
	"per_side" boolean DEFAULT false NOT NULL,
	"uses_material" boolean DEFAULT false NOT NULL,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "operation_types_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "operation_types_stage" CHECK ("operation_types"."stage" in ('sheet', 'piece') and ("operation_types"."stage" = 'sheet' or not "operation_types"."per_side")),
	CONSTRAINT "operation_types_code_form" CHECK ("operation_types"."code" ~ '^[a-z][a-z0-9_]{1,40}$' and not ("operation_types"."code" = any(array['sheeting', 'printing', 'coating', 'gang_separation', 'lamination', 'foil', 'spot_uv', 'emboss', 'die_cut', 'die_cut_emboss', 'guillotine', 'stripping', 'pasting', 'folding', 'binding', 'packing']::text[])))
);
--> statement-breakpoint
ALTER TABLE "operation_types" ADD CONSTRAINT "operation_types_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "operation_types_code" ON "operation_types" USING btree ("tenant_id","code");--> statement-breakpoint
CREATE UNIQUE INDEX "operation_types_label" ON "operation_types" USING btree ("tenant_id",lower("label"));--> statement-breakpoint
ALTER TABLE "machines" DROP CONSTRAINT "machines_operations";--> statement-breakpoint
ALTER TABLE "routing_steps" DROP CONSTRAINT "routing_steps_operation_known";--> statement-breakpoint
ALTER TABLE "operation_standards" DROP CONSTRAINT "operation_standards_operation";--> statement-breakpoint
ALTER TABLE "sales_order_bookings" ADD COLUMN "other_operations" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "operation_types" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "operation_types" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "operation_types" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
