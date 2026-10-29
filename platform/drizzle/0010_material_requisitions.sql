CREATE TABLE "material_requisitions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"mr_type" text NOT NULL,
	"job_doc_id" uuid,
	"purpose" text,
	"required_by" date,
	"remarks" text,
	"requested_by" uuid,
	"submitted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "material_requisitions_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "mr_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"mr_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"item_id" uuid NOT NULL,
	"specification" text DEFAULT '' NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"entry_quantity" numeric(18, 3) NOT NULL,
	"entry_uom" text NOT NULL,
	"decision" text DEFAULT 'pending' NOT NULL,
	"approved_qty" numeric(18, 3),
	"decision_reason" text,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"at_review" jsonb,
	"issued_qty" numeric(18, 3) DEFAULT '0' NOT NULL,
	"reordered_qty" numeric(18, 3) DEFAULT '0' NOT NULL,
	"sent_for_rfq_at" timestamp with time zone,
	CONSTRAINT "mr_lines_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "material_requisitions" ADD CONSTRAINT "material_requisitions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_requisitions" ADD CONSTRAINT "material_requisitions_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_requisitions" ADD CONSTRAINT "material_requisitions_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_requisitions" ADD CONSTRAINT "material_requisitions_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_requisitions" ADD CONSTRAINT "material_requisitions_job_fk" FOREIGN KEY ("tenant_id","job_doc_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mr_lines" ADD CONSTRAINT "mr_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mr_lines" ADD CONSTRAINT "mr_lines_mr_fk" FOREIGN KEY ("tenant_id","mr_id") REFERENCES "public"."material_requisitions"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mr_lines" ADD CONSTRAINT "mr_lines_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "material_requisitions_job" ON "material_requisitions" USING btree ("tenant_id","job_doc_id");--> statement-breakpoint
CREATE UNIQUE INDEX "mr_lines_no" ON "mr_lines" USING btree ("mr_id","line_no");--> statement-breakpoint
CREATE UNIQUE INDEX "mr_lines_item_spec" ON "mr_lines" USING btree ("mr_id","item_id","specification");--> statement-breakpoint
CREATE INDEX "mr_lines_item" ON "mr_lines" USING btree ("tenant_id","item_id");