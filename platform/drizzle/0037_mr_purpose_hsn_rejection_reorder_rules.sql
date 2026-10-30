CREATE TABLE "item_reorder_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"reorder_level" numeric(18, 3) NOT NULL,
	"reorder_qty" numeric(18, 3) NOT NULL,
	"lead_time_days" integer DEFAULT 7 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_reorder_rules_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "item_reorder_rules_figures" CHECK ("item_reorder_rules"."reorder_level" > 0 and "item_reorder_rules"."reorder_qty" > 0 and "item_reorder_rules"."lead_time_days" between 0 and 365 and "item_reorder_rules"."status" in ('active', 'deleted'))
);
--> statement-breakpoint
ALTER TABLE "material_requisitions" ADD COLUMN "purpose_category" text;--> statement-breakpoint
ALTER TABLE "mr_lines" ADD COLUMN "hsn_code" text;--> statement-breakpoint
ALTER TABLE "mr_lines" ADD COLUMN "rejection_accepted_by" uuid;--> statement-breakpoint
ALTER TABLE "mr_lines" ADD COLUMN "rejection_accepted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "item_reorder_rules" ADD CONSTRAINT "item_reorder_rules_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_reorder_rules" ADD CONSTRAINT "item_reorder_rules_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_reorder_rules" ADD CONSTRAINT "item_reorder_rules_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "item_reorder_rules_one_per_item" ON "item_reorder_rules" USING btree ("tenant_id","company_id","item_id") WHERE "item_reorder_rules"."status" = 'active';