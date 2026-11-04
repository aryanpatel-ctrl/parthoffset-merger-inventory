CREATE TABLE "ink_readings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"file_name" text NOT NULL,
	"sha256" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"page_area_sqm" numeric(10, 5) NOT NULL,
	"plates" jsonb NOT NULL,
	"warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"read_by" uuid,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ink_readings_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "ink_readings_area" CHECK ("ink_readings"."page_area_sqm" > 0)
);
--> statement-breakpoint
ALTER TABLE "job_sheets" ADD COLUMN "front_ink_reading_id" uuid;--> statement-breakpoint
ALTER TABLE "job_sheets" ADD COLUMN "back_ink_reading_id" uuid;--> statement-breakpoint
ALTER TABLE "ink_readings" ADD CONSTRAINT "ink_readings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ink_readings" ADD CONSTRAINT "ink_readings_read_by_fk" FOREIGN KEY ("tenant_id","read_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_sheets" ADD CONSTRAINT "job_sheets_front_ink_fk" FOREIGN KEY ("tenant_id","front_ink_reading_id") REFERENCES "public"."ink_readings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_sheets" ADD CONSTRAINT "job_sheets_back_ink_fk" FOREIGN KEY ("tenant_id","back_ink_reading_id") REFERENCES "public"."ink_readings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
-- Row-level security for the new table (same policy as 0001_tenant_isolation)
ALTER TABLE "ink_readings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ink_readings" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "ink_readings"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);
