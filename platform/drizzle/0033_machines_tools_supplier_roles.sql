CREATE TABLE "machines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"machine_type" text,
	"plate_type" text,
	"plate_length_mm" numeric(10, 2),
	"plate_width_mm" numeric(10, 2),
	"gripper_mm" numeric(10, 2),
	"department" text,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "machines_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "machines_plate_size" CHECK (("machines"."plate_length_mm" is null) = ("machines"."plate_width_mm" is null) and coalesce("machines"."plate_length_mm", 1) > 0 and coalesce("machines"."plate_width_mm", 1) > 0),
	CONSTRAINT "machines_gripper" CHECK ("machines"."gripper_mm" is null or "machines"."gripper_mm" >= 0)
);
--> statement-breakpoint
CREATE TABLE "tools" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"client_id" uuid,
	"product_id" uuid,
	"artwork_number" text,
	"supplier_id" uuid,
	"ups" integer,
	"die_type" text,
	"reference" text,
	"remark" text,
	"source_step_id" uuid,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tools_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "tools_kind" CHECK ("tools"."kind" in ('offset_die', 'emboss_block', 'foils_block')),
	CONSTRAINT "tools_for" CHECK ("tools"."product_id" is not null or "tools"."artwork_number" is not null),
	CONSTRAINT "tools_ups" CHECK ("tools"."ups" is null or "tools"."ups" > 0),
	CONSTRAINT "tools_die_type" CHECK ("tools"."die_type" is null or "tools"."kind" = 'offset_die')
);
--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "roles" text[] DEFAULT '{material}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "machines" ADD CONSTRAINT "machines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tools" ADD CONSTRAINT "tools_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tools" ADD CONSTRAINT "tools_client_fk" FOREIGN KEY ("tenant_id","client_id") REFERENCES "public"."clients"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tools" ADD CONSTRAINT "tools_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tools" ADD CONSTRAINT "tools_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tools" ADD CONSTRAINT "tools_source_step_fk" FOREIGN KEY ("tenant_id","source_step_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "machines_tenant_code" ON "machines" USING btree ("tenant_id","code");--> statement-breakpoint
CREATE UNIQUE INDEX "machines_tenant_name" ON "machines" USING btree ("tenant_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "tools_tenant_kind_code" ON "tools" USING btree ("tenant_id","kind",lower("code"));--> statement-breakpoint
CREATE UNIQUE INDEX "tools_source_step" ON "tools" USING btree ("tenant_id","source_step_id");--> statement-breakpoint
CREATE INDEX "tools_tenant_product" ON "tools" USING btree ("tenant_id","kind","product_id");--> statement-breakpoint
CREATE INDEX "tools_tenant_artwork" ON "tools" USING btree ("tenant_id","kind",lower("artwork_number"));--> statement-breakpoint
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_roles" CHECK (cardinality("suppliers"."roles") > 0 and "suppliers"."roles" <@ array['material', 'tooling']::text[]);