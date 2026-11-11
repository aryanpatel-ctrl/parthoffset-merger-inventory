CREATE TABLE "stock_period_closes" (
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"closed_through" text NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_period_closes_pk" PRIMARY KEY("tenant_id","company_id"),
	CONSTRAINT "stock_period_closes_month" CHECK ("stock_period_closes"."closed_through" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);
--> statement-breakpoint
ALTER TABLE "stock_period_closes" ADD CONSTRAINT "stock_period_closes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_period_closes" ADD CONSTRAINT "stock_period_closes_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_period_closes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "stock_period_closes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "stock_period_closes" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
