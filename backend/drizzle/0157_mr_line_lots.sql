-- The lots the reviewer chose for a job line (owner 2026-11-19, the Review line's Stock ▸): its hold sits on them and
-- its issue takes them first
CREATE TABLE "mr_line_lots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"line_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"storage_location_id" uuid NOT NULL,
	"batch" text DEFAULT '' NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mr_line_lots_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "mr_line_lots_quantity" CHECK ("mr_line_lots"."quantity" > 0)
);--> statement-breakpoint
ALTER TABLE "mr_line_lots" ADD CONSTRAINT "mr_line_lots_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mr_line_lots" ADD CONSTRAINT "mr_line_lots_line_fk" FOREIGN KEY ("tenant_id","line_id") REFERENCES "public"."mr_lines"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mr_line_lots" ADD CONSTRAINT "mr_line_lots_location_fk" FOREIGN KEY ("tenant_id","storage_location_id") REFERENCES "public"."storage_locations"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mr_line_lots_lot" ON "mr_line_lots" USING btree ("line_id","storage_location_id","batch");--> statement-breakpoint
CREATE INDEX "mr_line_lots_line" ON "mr_line_lots" USING btree ("tenant_id","line_id");--> statement-breakpoint
ALTER TABLE "mr_line_lots" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mr_line_lots" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "mr_line_lots" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
