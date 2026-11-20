-- What a process needs before it can start (owner 2026-11-19, the Process Master): the material types it takes and the
-- tools it needs, per process the factory changed; a process with no row keeps the platform's defaults
CREATE TABLE "operation_requirements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"material_types" text[] DEFAULT '{}'::text[] NOT NULL,
	"tools" text[] DEFAULT '{}'::text[] NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "operation_requirements_materials" CHECK ("operation_requirements"."material_types" <@ array['paper', 'ink', 'films', 'packing', 'other']::text[]),
	CONSTRAINT "operation_requirements_tools" CHECK ("operation_requirements"."tools" <@ array['printing_plate', 'coating_plate', 'die_drawing', 'foils', 'emboss']::text[])
);--> statement-breakpoint
ALTER TABLE "operation_requirements" ADD CONSTRAINT "operation_requirements_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "operation_requirements_code" ON "operation_requirements" USING btree ("tenant_id","code");
--> statement-breakpoint
ALTER TABLE "operation_requirements" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "operation_requirements" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "operation_requirements" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
