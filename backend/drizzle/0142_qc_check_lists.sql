-- Manufacturing: QC check lists (backend/docs/erpnext-gap-review.md Q1, J5; ERPNext: Quality Inspection Template and its
-- parameters): a list for the final check of some categories' finished goods, or for an operation's in-process check;
-- each product of an FG check judged on its own list's readings; an Operation Card's in-process check
CREATE TABLE "qc_check_lists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"stage" text NOT NULL,
	"operation" text,
	"category_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "qc_check_lists_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "qc_check_lists_stage" CHECK ("qc_check_lists"."stage" in ('final', 'in_process')),
	CONSTRAINT "qc_check_lists_operation" CHECK (("qc_check_lists"."stage" = 'in_process') = ("qc_check_lists"."operation" is not null))
);
--> statement-breakpoint
ALTER TABLE "qc_check_lists" ADD CONSTRAINT "qc_check_lists_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "qc_check_lists_name" ON "qc_check_lists" USING btree ("tenant_id",lower("name"));--> statement-breakpoint
ALTER TABLE "qc_check_lists" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "qc_check_lists" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "qc_check_lists" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
CREATE TABLE "qc_check_list_parameters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"list_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"parameter" text NOT NULL,
	"numeric" boolean DEFAULT false NOT NULL,
	"min_value" numeric(14, 4),
	"max_value" numeric(14, 4),
	"expected" text,
	"unit" text,
	CONSTRAINT "qc_check_list_parameters_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "qc_check_list_parameters_range" CHECK ("qc_check_list_parameters"."min_value" is null or "qc_check_list_parameters"."max_value" is null or "qc_check_list_parameters"."min_value" <= "qc_check_list_parameters"."max_value")
);
--> statement-breakpoint
ALTER TABLE "qc_check_list_parameters" ADD CONSTRAINT "qc_check_list_parameters_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "qc_check_list_parameters" ADD CONSTRAINT "qc_check_list_parameters_list_fk" FOREIGN KEY ("tenant_id","list_id") REFERENCES "public"."qc_check_lists"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "qc_check_list_parameters_seq" ON "qc_check_list_parameters" USING btree ("tenant_id","list_id","seq");--> statement-breakpoint
ALTER TABLE "qc_check_list_parameters" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "qc_check_list_parameters" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "qc_check_list_parameters" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "fg_quality_check_lines" ADD COLUMN "check_list_id" uuid;--> statement-breakpoint
ALTER TABLE "fg_quality_check_lines" ADD COLUMN "checks" jsonb;--> statement-breakpoint
CREATE TABLE "process_quality_checks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"opc_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"check_list_id" uuid,
	"inspection_date" date NOT NULL,
	"inspector_id" uuid,
	"sample_size" integer DEFAULT 1 NOT NULL,
	"checks" jsonb NOT NULL,
	"result" text NOT NULL,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "process_quality_checks_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "process_quality_checks_result" CHECK ("process_quality_checks"."result" in ('accepted', 'rejected'))
);
--> statement-breakpoint
ALTER TABLE "process_quality_checks" ADD CONSTRAINT "process_quality_checks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_quality_checks" ADD CONSTRAINT "process_quality_checks_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_quality_checks" ADD CONSTRAINT "process_quality_checks_opc_fk" FOREIGN KEY ("tenant_id","opc_id") REFERENCES "public"."operation_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_quality_checks" ADD CONSTRAINT "process_quality_checks_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "process_quality_checks_opc" ON "process_quality_checks" USING btree ("tenant_id","opc_id");--> statement-breakpoint
ALTER TABLE "process_quality_checks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "process_quality_checks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "process_quality_checks" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
