CREATE TABLE "job_sheet_pending_closures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"sheet_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"batch_id" uuid,
	"batch_name" text,
	"order_qty" integer NOT NULL,
	"produced_qty" integer NOT NULL,
	"pending_qty" integer NOT NULL,
	"reason" text NOT NULL,
	"closed_by" uuid,
	"closed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_sheet_pending_closures_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "job_sheet_pending_closures_qty" CHECK ("job_sheet_pending_closures"."pending_qty" <> 0),
	CONSTRAINT "job_sheet_pending_closures_reason" CHECK (length(btrim("job_sheet_pending_closures"."reason")) >= 5)
);
--> statement-breakpoint
ALTER TABLE "job_sheet_pending_closures" ADD CONSTRAINT "job_sheet_pending_closures_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_sheet_pending_closures" ADD CONSTRAINT "job_sheet_pending_closures_sheet_fk" FOREIGN KEY ("tenant_id","sheet_id") REFERENCES "public"."job_sheets"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_sheet_pending_closures" ADD CONSTRAINT "job_sheet_pending_closures_order_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."orders_received"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_sheet_pending_closures" ADD CONSTRAINT "job_sheet_pending_closures_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_sheet_pending_closures" ADD CONSTRAINT "job_sheet_pending_closures_by_fk" FOREIGN KEY ("tenant_id","closed_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_sheet_pending_closures_order" ON "job_sheet_pending_closures" USING btree ("tenant_id","order_id");