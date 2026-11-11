CREATE TABLE "job_bom_selections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"sob_id" uuid NOT NULL,
	"bom_version_id" uuid NOT NULL,
	"selected_by" uuid,
	"selected_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "job_bom_selections" ADD CONSTRAINT "job_bom_selections_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_bom_selections" ADD CONSTRAINT "job_bom_selections_sob_fk" FOREIGN KEY ("tenant_id","sob_id") REFERENCES "public"."sales_order_bookings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_bom_selections" ADD CONSTRAINT "job_bom_selections_version_fk" FOREIGN KEY ("tenant_id","bom_version_id") REFERENCES "public"."bom_versions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "job_bom_selections_sob" ON "job_bom_selections" USING btree ("tenant_id","sob_id");--> statement-breakpoint
CREATE INDEX "job_bom_selections_version" ON "job_bom_selections" USING btree ("tenant_id","bom_version_id");--> statement-breakpoint
ALTER TABLE "job_bom_selections" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_bom_selections" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_bom_selections"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
