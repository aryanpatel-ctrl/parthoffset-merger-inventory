CREATE TABLE "job_card_stock_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"result" text NOT NULL,
	"method" text NOT NULL,
	"remarks" text,
	"figures" jsonb NOT NULL,
	"checked_by" uuid,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_card_stock_checks_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "job_card_stock_checks_result" CHECK ("job_card_stock_checks"."result" in ('stock_available', 'stock_shortfall')),
	CONSTRAINT "job_card_stock_checks_method" CHECK ("job_card_stock_checks"."method" in ('manual', 'auto'))
);
--> statement-breakpoint
ALTER TABLE "job_card_stock_checks" ADD CONSTRAINT "job_card_stock_checks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_stock_checks" ADD CONSTRAINT "job_card_stock_checks_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_card_stock_checks_card" ON "job_card_stock_checks" USING btree ("tenant_id","card_id","checked_at");