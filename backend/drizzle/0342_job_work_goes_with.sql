-- What goes with a job work order, chosen on its draft (owner 2026-12-25): its operation's material (store material and,
-- ticked, floor items such as the lamination adhesive), its tools, and other things (a sample, a proof); tools and
-- things that must come back are back (or handed over / kept with why) before it closes
ALTER TABLE "job_work_order_materials" ADD COLUMN "source" text DEFAULT 'wip' NOT NULL;
--> statement-breakpoint
ALTER TABLE "job_work_order_materials" ADD CONSTRAINT "job_work_order_materials_source" CHECK ("job_work_order_materials"."source" in ('wip', 'floor'));
--> statement-breakpoint
CREATE TABLE "job_work_order_choices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"jwo_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"mr_line_id" uuid,
	"tool_id" uuid,
	"send" boolean NOT NULL,
	"quantity" numeric(18, 3),
	"reason" text,
	CONSTRAINT "job_work_order_choices_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "job_work_order_choices_kind" CHECK (("job_work_order_choices"."kind" = 'material' and "job_work_order_choices"."mr_line_id" is not null and "job_work_order_choices"."tool_id" is null) or ("job_work_order_choices"."kind" = 'tool' and "job_work_order_choices"."tool_id" is not null and "job_work_order_choices"."mr_line_id" is null and "job_work_order_choices"."quantity" is null)),
	CONSTRAINT "job_work_order_choices_quantity" CHECK ("job_work_order_choices"."quantity" is null or "job_work_order_choices"."quantity" >= 0)
);
--> statement-breakpoint
CREATE TABLE "job_work_order_tools" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"jwo_id" uuid NOT NULL,
	"tool_id" uuid NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	"from_jwo_id" uuid,
	"handed_to_jwo_id" uuid,
	"back_at" timestamp with time zone,
	"back_by" uuid,
	"damaged" boolean DEFAULT false NOT NULL,
	"back_note" text,
	"from_run" boolean DEFAULT false NOT NULL,
	CONSTRAINT "job_work_order_tools_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "job_work_order_tools_end" CHECK ("job_work_order_tools"."back_at" is null or "job_work_order_tools"."handed_to_jwo_id" is null)
);
--> statement-breakpoint
CREATE TABLE "job_work_order_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"jwo_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"description" text NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"unit" text NOT NULL,
	"must_return" boolean NOT NULL,
	"back_qty" numeric(18, 3) DEFAULT '0' NOT NULL,
	"back_at" timestamp with time zone,
	"kept_reason" text,
	"kept_at" timestamp with time zone,
	"note" text,
	CONSTRAINT "job_work_order_items_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "job_work_order_items_figures" CHECK ("job_work_order_items"."quantity" > 0 and "job_work_order_items"."back_qty" >= 0 and "job_work_order_items"."back_qty" <= "job_work_order_items"."quantity")
);
--> statement-breakpoint
ALTER TABLE "job_work_order_choices" ADD CONSTRAINT "job_work_order_choices_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_order_tools" ADD CONSTRAINT "job_work_order_tools_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_order_items" ADD CONSTRAINT "job_work_order_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_order_choices" ADD CONSTRAINT "job_work_order_choices_jwo_fk" FOREIGN KEY ("tenant_id","jwo_id") REFERENCES "public"."job_work_orders"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_order_choices" ADD CONSTRAINT "job_work_order_choices_mr_line_fk" FOREIGN KEY ("tenant_id","mr_line_id") REFERENCES "public"."mr_lines"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_order_choices" ADD CONSTRAINT "job_work_order_choices_tool_fk" FOREIGN KEY ("tenant_id","tool_id") REFERENCES "public"."tools"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_order_tools" ADD CONSTRAINT "job_work_order_tools_jwo_fk" FOREIGN KEY ("tenant_id","jwo_id") REFERENCES "public"."job_work_orders"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_order_tools" ADD CONSTRAINT "job_work_order_tools_tool_fk" FOREIGN KEY ("tenant_id","tool_id") REFERENCES "public"."tools"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_order_tools" ADD CONSTRAINT "job_work_order_tools_from_fk" FOREIGN KEY ("tenant_id","from_jwo_id") REFERENCES "public"."job_work_orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_order_tools" ADD CONSTRAINT "job_work_order_tools_handed_fk" FOREIGN KEY ("tenant_id","handed_to_jwo_id") REFERENCES "public"."job_work_orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "job_work_order_items" ADD CONSTRAINT "job_work_order_items_jwo_fk" FOREIGN KEY ("tenant_id","jwo_id") REFERENCES "public"."job_work_orders"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "job_work_order_choices_line" ON "job_work_order_choices" USING btree ("tenant_id","jwo_id","mr_line_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "job_work_order_choices_tool" ON "job_work_order_choices" USING btree ("tenant_id","jwo_id","tool_id");
--> statement-breakpoint
CREATE INDEX "job_work_order_choices_jwo_fk_idx" ON "job_work_order_choices" USING btree ("tenant_id","jwo_id");
--> statement-breakpoint
CREATE INDEX "job_work_order_choices_mr_line_fk_idx" ON "job_work_order_choices" USING btree ("tenant_id","mr_line_id");
--> statement-breakpoint
CREATE INDEX "job_work_order_choices_tool_fk_idx" ON "job_work_order_choices" USING btree ("tenant_id","tool_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "job_work_order_tools_one" ON "job_work_order_tools" USING btree ("tenant_id","jwo_id","tool_id");
--> statement-breakpoint
CREATE INDEX "job_work_order_tools_jwo_fk_idx" ON "job_work_order_tools" USING btree ("tenant_id","jwo_id");
--> statement-breakpoint
CREATE INDEX "job_work_order_tools_tool_fk_idx" ON "job_work_order_tools" USING btree ("tenant_id","tool_id");
--> statement-breakpoint
CREATE INDEX "job_work_order_tools_from_fk_idx" ON "job_work_order_tools" USING btree ("tenant_id","from_jwo_id");
--> statement-breakpoint
CREATE INDEX "job_work_order_tools_handed_fk_idx" ON "job_work_order_tools" USING btree ("tenant_id","handed_to_jwo_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "job_work_order_items_line" ON "job_work_order_items" USING btree ("tenant_id","jwo_id","line_no");
--> statement-breakpoint
CREATE INDEX "job_work_order_items_jwo_fk_idx" ON "job_work_order_items" USING btree ("tenant_id","jwo_id");
--> statement-breakpoint
ALTER TABLE "job_work_order_choices" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "job_work_order_choices" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_work_order_choices" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "job_work_order_tools" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "job_work_order_tools" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_work_order_tools" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "job_work_order_items" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "job_work_order_items" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_work_order_items" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
