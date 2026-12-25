-- Rev3 §01 step 05 / §10 / exception 02 (owner 2026-12-24, baby step 11): a change asked after an ArtWork is locked is
-- a change request on it. Raised (with what it affects read from the flow, kept as it stood) it holds the order: no
-- new Job Sheet, MR, Submit to Production or dispatch. Approved, the ArtWork goes back for its new version (the old
-- one kept in its history); rejected, the locked version stays. The hold comes off only after the review: on
-- rejection, or verified once the new version is approved and locked, with what happens to the old output said.
CREATE TABLE "artwork_changes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL,
  "artwork_id" uuid NOT NULL,
  "order_id" uuid NOT NULL,
  "number" integer NOT NULL,
  "status" text DEFAULT 'raised' NOT NULL,
  "cause" text NOT NULL,
  "reason" text NOT NULL,
  "new_file" text,
  "from_version" integer NOT NULL,
  "impact" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "held_order" boolean DEFAULT false NOT NULL,
  "raised_by" uuid,
  "raised_at" timestamp with time zone DEFAULT now() NOT NULL,
  "decided_by" uuid,
  "decided_at" timestamp with time zone,
  "decision_note" text,
  "verified_by" uuid,
  "verified_at" timestamp with time zone,
  "to_version" integer,
  "disposition" text,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "artwork_changes_tenant_id" UNIQUE("tenant_id","id"),
  CONSTRAINT "artwork_changes_number" UNIQUE("artwork_id","number"),
  CONSTRAINT "artwork_changes_status" CHECK ("status" in ('raised', 'approved', 'rejected', 'verified')),
  CONSTRAINT "artwork_changes_cause" CHECK ("cause" in ('client', 'ours', 'spec')),
  CONSTRAINT "artwork_changes_number_positive" CHECK ("number" > 0),
  CONSTRAINT "artwork_changes_decided" CHECK (("status" = 'raised') = ("decided_at" is null)),
  CONSTRAINT "artwork_changes_verified" CHECK (("status" = 'verified') = ("verified_at" is not null and "disposition" is not null))
);
--> statement-breakpoint
ALTER TABLE "artwork_changes" ADD CONSTRAINT "artwork_changes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artwork_changes" ADD CONSTRAINT "artwork_changes_artwork_fk" FOREIGN KEY ("tenant_id","artwork_id") REFERENCES "public"."artworks"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artwork_changes" ADD CONSTRAINT "artwork_changes_order_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."orders_received"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artwork_changes" ADD CONSTRAINT "artwork_changes_raised_by_fk" FOREIGN KEY ("tenant_id","raised_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artwork_changes" ADD CONSTRAINT "artwork_changes_decided_by_fk" FOREIGN KEY ("tenant_id","decided_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "artwork_changes" ADD CONSTRAINT "artwork_changes_verified_by_fk" FOREIGN KEY ("tenant_id","verified_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "artwork_changes_one_open" ON "artwork_changes" USING btree ("artwork_id") WHERE "status" in ('raised', 'approved');--> statement-breakpoint
CREATE INDEX "artwork_changes_artwork_fk_idx" ON "artwork_changes" USING btree ("tenant_id","artwork_id");--> statement-breakpoint
CREATE INDEX "artwork_changes_order_fk_idx" ON "artwork_changes" USING btree ("tenant_id","order_id");--> statement-breakpoint
CREATE INDEX "artwork_changes_raised_by_fk_idx" ON "artwork_changes" USING btree ("tenant_id","raised_by");--> statement-breakpoint
CREATE INDEX "artwork_changes_decided_by_fk_idx" ON "artwork_changes" USING btree ("tenant_id","decided_by");--> statement-breakpoint
CREATE INDEX "artwork_changes_verified_by_fk_idx" ON "artwork_changes" USING btree ("tenant_id","verified_by");--> statement-breakpoint
CREATE TRIGGER "artwork_changes_updated_at" BEFORE UPDATE ON "artwork_changes" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "artwork_changes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "artwork_changes" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "artwork_changes" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
