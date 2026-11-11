ALTER TABLE "ink_readings" ADD COLUMN "page_width_in" numeric(7, 2);--> statement-breakpoint
ALTER TABLE "ink_readings" ADD COLUMN "page_length_in" numeric(7, 2);--> statement-breakpoint
ALTER TABLE "job_sheet_rows" ADD COLUMN "artwork_version" integer;--> statement-breakpoint
ALTER TABLE "job_sheet_rows" ADD COLUMN "bom_version_id" uuid;--> statement-breakpoint
ALTER TABLE "job_sheet_rows" ADD COLUMN "separated_width_in" numeric(7, 2);--> statement-breakpoint
ALTER TABLE "job_sheet_rows" ADD COLUMN "separated_length_in" numeric(7, 2);--> statement-breakpoint
ALTER TABLE "job_sheet_rows" ADD COLUMN "separated_sheets_per_parent" integer;--> statement-breakpoint
ALTER TABLE "job_sheets" ADD COLUMN "completion_warnings" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "job_sheet_rows" ADD CONSTRAINT "job_sheet_rows_bom_fk" FOREIGN KEY ("tenant_id","bom_version_id") REFERENCES "public"."bom_versions"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_sheet_rows" ADD CONSTRAINT "job_sheet_rows_separated" CHECK (("job_sheet_rows"."separated_width_in" is null and "job_sheet_rows"."separated_length_in" is null and "job_sheet_rows"."separated_sheets_per_parent" is null) or ("job_sheet_rows"."separated_width_in" > 0 and "job_sheet_rows"."separated_length_in" > 0 and "job_sheet_rows"."separated_sheets_per_parent" > 0));