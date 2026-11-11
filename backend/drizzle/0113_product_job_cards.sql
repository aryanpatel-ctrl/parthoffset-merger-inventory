CREATE TABLE "job_card_products" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"row_id" uuid NOT NULL,
	"gang_job_id" uuid NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_card_products_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
ALTER TABLE "job_card_rows" ADD COLUMN "artwork_version" integer;--> statement-breakpoint
ALTER TABLE "job_card_rows" ADD COLUMN "bom_version_id" uuid;--> statement-breakpoint
ALTER TABLE "job_card_rows" ADD COLUMN "separated_width_in" numeric(7, 2);--> statement-breakpoint
ALTER TABLE "job_card_rows" ADD COLUMN "separated_length_in" numeric(7, 2);--> statement-breakpoint
ALTER TABLE "job_card_rows" ADD COLUMN "separated_sheets_per_parent" integer;--> statement-breakpoint
ALTER TABLE "job_card_rows" ADD COLUMN "pieces_per_pack" integer;--> statement-breakpoint
ALTER TABLE "job_cards" ADD COLUMN "planned_operations" jsonb;--> statement-breakpoint
ALTER TABLE "job_cards" ADD COLUMN "plan_blocks" jsonb;--> statement-breakpoint
ALTER TABLE "job_card_products" ADD CONSTRAINT "job_card_products_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_products" ADD CONSTRAINT "job_card_products_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_products" ADD CONSTRAINT "job_card_products_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_products" ADD CONSTRAINT "job_card_products_row_fk" FOREIGN KEY ("tenant_id","row_id") REFERENCES "public"."job_card_rows"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_products" ADD CONSTRAINT "job_card_products_gang_fk" FOREIGN KEY ("tenant_id","gang_job_id") REFERENCES "public"."gang_jobs"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "job_card_products_row" ON "job_card_products" USING btree ("tenant_id","row_id");--> statement-breakpoint
CREATE INDEX "job_card_products_card" ON "job_card_products" USING btree ("tenant_id","card_id");--> statement-breakpoint
CREATE INDEX "job_card_products_gang" ON "job_card_products" USING btree ("tenant_id","gang_job_id");--> statement-breakpoint
ALTER TABLE "job_card_rows" ADD CONSTRAINT "job_card_rows_bom_fk" FOREIGN KEY ("tenant_id","bom_version_id") REFERENCES "public"."bom_versions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_products" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_card_products" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_card_products" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
