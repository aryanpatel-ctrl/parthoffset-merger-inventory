-- No material rules (owner 2026-11-17: "those make the complication"). What a job uses besides its paper (the Job Sheet)
-- and its inks (the imposed PDF) is typed on its Job Card: job_card_materials. A Job Card that is not cancelled keeps
-- what the rules had put on it, as typed lines (its latest calculation's rule lines, one line an item and unit), so its
-- demand and MR ask the same. Then the rules' table and rights go. Row-level security set aside for the move (the owner role)
CREATE TABLE "job_card_materials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"card_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"quantity" numeric(18, 6) NOT NULL,
	"uom" text NOT NULL,
	"remark" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_card_materials_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "job_card_materials_quantity" CHECK ("job_card_materials"."quantity" > 0)
);
--> statement-breakpoint
ALTER TABLE "job_card_materials" ADD CONSTRAINT "job_card_materials_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_materials" ADD CONSTRAINT "job_card_materials_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_card_materials" ADD CONSTRAINT "job_card_materials_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_card_materials_card" ON "job_card_materials" USING btree ("tenant_id","card_id");--> statement-breakpoint
CREATE INDEX "job_card_materials_item" ON "job_card_materials" USING btree ("tenant_id","item_id");--> statement-breakpoint
ALTER TABLE "documents" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_cards" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "material_calculation_snapshots" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "users" NO FORCE ROW LEVEL SECURITY;--> statement-breakpoint
-- What the rules had put on each Job Card still in use: its latest calculation's rule lines, added up an item and unit
INSERT INTO "job_card_materials" ("tenant_id", "card_id", "item_id", "quantity", "uom", "remark", "created_by")
SELECT s."tenant_id", s."card_id", (l->>'itemId')::uuid, sum((l->>'quantity')::numeric), l->>'uom', 'Carried from the material rules', null
  FROM "material_calculation_snapshots" s
  JOIN "documents" d ON d."id" = s."card_id" AND d."status" <> 'cancelled'
  CROSS JOIN LATERAL jsonb_array_elements(s."lines") l
 WHERE s."revision" = (SELECT max(x."revision") FROM "material_calculation_snapshots" x WHERE x."card_id" = s."card_id")
   AND l->>'source' = 'Material rule'
 GROUP BY s."tenant_id", s."card_id", l->>'itemId', l->>'uom'
HAVING sum((l->>'quantity')::numeric) > 0;--> statement-breakpoint
UPDATE "roles" SET "permissions" = array(SELECT p FROM unnest("permissions") p WHERE p NOT IN ('materialRule_read', 'materialRule_create', 'materialRule_update', 'materialRule_approve'))
  WHERE "permissions" && ARRAY['materialRule_read', 'materialRule_create', 'materialRule_update', 'materialRule_approve'];--> statement-breakpoint
UPDATE "users" SET "extra_permissions" = array(SELECT p FROM unnest("extra_permissions") p WHERE p NOT IN ('materialRule_read', 'materialRule_create', 'materialRule_update', 'materialRule_approve'))
  WHERE "extra_permissions" && ARRAY['materialRule_read', 'materialRule_create', 'materialRule_update', 'materialRule_approve'];--> statement-breakpoint
UPDATE "users" SET "revoked_permissions" = array(SELECT p FROM unnest("revoked_permissions") p WHERE p NOT IN ('materialRule_read', 'materialRule_create', 'materialRule_update', 'materialRule_approve'))
  WHERE "revoked_permissions" && ARRAY['materialRule_read', 'materialRule_create', 'materialRule_update', 'materialRule_approve'];--> statement-breakpoint
ALTER TABLE "documents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_cards" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "material_calculation_snapshots" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "users" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "material_rules" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "material_rules" CASCADE;--> statement-breakpoint
ALTER TABLE "job_card_materials" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_card_materials" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_card_materials" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
