-- Manufacturing rebuild F6 (backend/docs/manufacturing-erp-flow.md): an FG Quality Check (ERPNext: Quality Inspection;
-- SAP: the usage decision) splits a Production Receipt's quality stock into usable and blocked
CREATE TABLE "fg_quality_checks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"receipt_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"inspection_date" date NOT NULL,
	"inspector_id" uuid,
	"sample_size" integer,
	"checks" jsonb NOT NULL,
	"note" text,
	"material_doc_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fg_quality_checks_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "fg_quality_checks" ADD CONSTRAINT "fg_quality_checks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fg_quality_checks" ADD CONSTRAINT "fg_quality_checks_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fg_quality_checks" ADD CONSTRAINT "fg_quality_checks_receipt_fk" FOREIGN KEY ("tenant_id","receipt_id") REFERENCES "public"."production_receipts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fg_quality_checks" ADD CONSTRAINT "fg_quality_checks_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fg_quality_checks" ADD CONSTRAINT "fg_quality_checks_inspector_fk" FOREIGN KEY ("tenant_id","inspector_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "fg_quality_checks_receipt" ON "fg_quality_checks" USING btree ("tenant_id","receipt_id");--> statement-breakpoint
ALTER TABLE "fg_quality_checks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "fg_quality_checks" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "fg_quality_checks" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE TABLE "fg_quality_check_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"check_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"order_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"batch" text NOT NULL,
	"quantity" numeric(14, 3) NOT NULL,
	"accepted" numeric(14, 3) NOT NULL,
	"rejected" numeric(14, 3) NOT NULL,
	"reject_reason_id" uuid,
	CONSTRAINT "fg_quality_check_lines_split" CHECK ("fg_quality_check_lines"."accepted" >= 0 and "fg_quality_check_lines"."rejected" >= 0 and "fg_quality_check_lines"."accepted" + "fg_quality_check_lines"."rejected" = "fg_quality_check_lines"."quantity")
);
--> statement-breakpoint
ALTER TABLE "fg_quality_check_lines" ADD CONSTRAINT "fg_quality_check_lines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fg_quality_check_lines" ADD CONSTRAINT "fg_quality_check_lines_check_fk" FOREIGN KEY ("tenant_id","check_id") REFERENCES "public"."fg_quality_checks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fg_quality_check_lines" ADD CONSTRAINT "fg_quality_check_lines_reason_fk" FOREIGN KEY ("tenant_id","reject_reason_id") REFERENCES "public"."reasons"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "fg_quality_check_lines_check" ON "fg_quality_check_lines" USING btree ("tenant_id","check_id");--> statement-breakpoint
ALTER TABLE "fg_quality_check_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "fg_quality_check_lines" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "fg_quality_check_lines" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
