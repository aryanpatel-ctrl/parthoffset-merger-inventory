-- Operator skills (owner 2026-12-21, plan.txt: the Operator Master's "skills and machine eligibility"; step 15
-- "Authorised operator"): the processes each shop-floor person is qualified for (Process Master codes), each until a
-- date when the qualification runs out (none: no end). Start, Hand over and Production Planning take an operator only
-- for a machine they run and a process they hold a skill for (setting production.operator_check). So nobody is stopped
-- today, every person gets the processes of the machines they already run.
CREATE TABLE "floor_person_skills" (
	"tenant_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"operation" text NOT NULL,
	"valid_until" date,
	CONSTRAINT "floor_person_skills_person_id_operation_pk" PRIMARY KEY("person_id","operation"),
	CONSTRAINT "floor_person_skills_operation" CHECK (length("operation") between 1 and 60)
);
--> statement-breakpoint
ALTER TABLE "floor_person_skills" ADD CONSTRAINT "floor_person_skills_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "floor_person_skills" ADD CONSTRAINT "floor_person_skills_person_fk" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."floor_people"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "floor_person_skills_person_id_fk_idx" ON "floor_person_skills" USING btree ("tenant_id","person_id");--> statement-breakpoint
ALTER TABLE "floor_person_skills" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "floor_person_skills" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "floor_person_skills"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
INSERT INTO "floor_person_skills" ("tenant_id", "person_id", "operation")
SELECT DISTINCT w."tenant_id", w."person_id", k.op
FROM "floor_person_work_centres" w JOIN "machines" m ON m."id" = w."machine_id" CROSS JOIN LATERAL unnest(m."operation_kinds") AS k(op)
ON CONFLICT DO NOTHING;
