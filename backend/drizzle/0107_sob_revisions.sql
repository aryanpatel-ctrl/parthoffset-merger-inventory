CREATE TABLE "sob_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"sob_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"snapshot" jsonb NOT NULL,
	"reason" text,
	"approved_by" uuid,
	"approved_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sales_order_bookings" ADD COLUMN "board_direction" text;--> statement-breakpoint
ALTER TABLE "sales_order_bookings" ADD COLUMN "revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sales_order_bookings" ADD COLUMN "approved_by" uuid;--> statement-breakpoint
ALTER TABLE "sales_order_bookings" ADD COLUMN "approved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sob_revisions" ADD CONSTRAINT "sob_revisions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sob_revisions" ADD CONSTRAINT "sob_revisions_sob_fk" FOREIGN KEY ("tenant_id","sob_id") REFERENCES "public"."sales_order_bookings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sob_revisions_one" ON "sob_revisions" USING btree ("tenant_id","sob_id","revision");--> statement-breakpoint
ALTER TABLE "sob_revisions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "sob_revisions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "sob_revisions"
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
-- A completed SOB was approved as it was completed: its first revision, as it stands now
UPDATE "sales_order_bookings" SET "revision" = 1, "approved_at" = "completed_at" WHERE "completed_at" IS NOT NULL;--> statement-breakpoint
INSERT INTO "sob_revisions" ("tenant_id", "sob_id", "revision", "snapshot", "approved_at")
  SELECT s."tenant_id", s."id", 1, to_jsonb(s) - 'tenant_id' - 'id' - 'created_at' - 'updated_at', s."completed_at"
  FROM "sales_order_bookings" s WHERE s."completed_at" IS NOT NULL;
