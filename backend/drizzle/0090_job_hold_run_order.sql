CREATE TABLE "job_card_holds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"held_by" uuid,
	"held_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resumed_by" uuid,
	"resumed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "job_card_operations" ADD COLUMN "run_position" integer;--> statement-breakpoint
ALTER TABLE "job_card_holds" ADD CONSTRAINT "job_card_holds_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_holds" ADD CONSTRAINT "job_card_holds_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_card_holds_card" ON "job_card_holds" USING btree ("tenant_id","card_id");--> statement-breakpoint
CREATE UNIQUE INDEX "job_card_holds_one_open" ON "job_card_holds" USING btree ("card_id") WHERE "job_card_holds"."resumed_at" is null;--> statement-breakpoint
ALTER TABLE "job_card_holds" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_card_holds" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_card_holds"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
