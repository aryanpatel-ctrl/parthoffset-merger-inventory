-- Firm stock holds (owner 2026-11-17): the line held first keeps its stock (mr_lines.held_since, filled from the time
-- each approved line was decided); what of an issue came from the line's own goods (mr_lines.issued_own_qty, so an issue
-- from free stock never eats them; filled as the old rule had it: issues took the line's own goods first); purchases
-- made through MRP planning tied to the job lines they cover (mrp_proposals.covers, mr_line_pegs)
ALTER TABLE "mr_lines" ADD COLUMN "issued_own_qty" numeric(18, 3) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "mr_lines" ADD COLUMN "held_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mrp_proposals" ADD COLUMN "covers" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
CREATE TABLE "mr_line_pegs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"supply_line_id" uuid NOT NULL,
	"demand_line_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"quantity" numeric(18, 3) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mr_line_pegs_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "mr_line_pegs_quantity" CHECK ("mr_line_pegs"."quantity" > 0)
);
--> statement-breakpoint
ALTER TABLE "mr_line_pegs" ADD CONSTRAINT "mr_line_pegs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mr_line_pegs" ADD CONSTRAINT "mr_line_pegs_supply_fk" FOREIGN KEY ("tenant_id","supply_line_id") REFERENCES "public"."mr_lines"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mr_line_pegs" ADD CONSTRAINT "mr_line_pegs_demand_fk" FOREIGN KEY ("tenant_id","demand_line_id") REFERENCES "public"."mr_lines"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mr_line_pegs_pair" ON "mr_line_pegs" USING btree ("supply_line_id","demand_line_id");--> statement-breakpoint
CREATE INDEX "mr_line_pegs_demand" ON "mr_line_pegs" USING btree ("tenant_id","demand_line_id");--> statement-breakpoint
ALTER TABLE "mr_line_pegs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mr_line_pegs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "mr_line_pegs" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
-- Every approved line holds from when it was decided (an old line with no decision time: from its MR's submission)
UPDATE "mr_lines" l SET "held_since" = coalesce(l."decided_at", m."submitted_at", m."created_at")
FROM "material_requisitions" m WHERE m."id" = l."mr_id" AND l."decision" = 'approved' AND l."held_since" IS NULL;--> statement-breakpoint
-- What was issued came from the line's own goods first (the old rule): the part of it its receipts cover
UPDATE "mr_lines" l SET "issued_own_qty" = least(l."issued_qty", r."q")
FROM (
	SELECT pl."mr_line_id", sum(pl."received_stock") AS "q" FROM "po_lines" pl JOIN "documents" d ON d."id" = pl."po_id"
	WHERE pl."mr_line_id" IS NOT NULL AND d."status" <> 'cancelled' AND pl."status" <> 'cancelled' GROUP BY pl."mr_line_id"
) r
WHERE r."mr_line_id" = l."id" AND l."issued_qty" > 0;
