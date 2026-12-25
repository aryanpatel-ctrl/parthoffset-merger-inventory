-- Manufacturing step 7 (owner 2026-12-24): Material Issue (the 40-page PDF, page 9). The supervisor's issue request
-- for one operation of a released work order is a draft issue slip of the stores (material_issues) with that
-- operation's store-kept lines; this links each slip to the work order's operation it is for
CREATE TABLE "work_order_issues" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"wo_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"issue_id" uuid NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_order_issues_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "work_order_issues_seq" CHECK ("work_order_issues"."seq" > 0)
);
--> statement-breakpoint
ALTER TABLE "work_order_issues" ADD CONSTRAINT "work_order_issues_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_issues" ADD CONSTRAINT "work_order_issues_wo_fk" FOREIGN KEY ("tenant_id","wo_id") REFERENCES "public"."work_orders"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "work_order_issues" ADD CONSTRAINT "work_order_issues_issue_fk" FOREIGN KEY ("tenant_id","issue_id") REFERENCES "public"."material_issues"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "work_order_issues_issue" ON "work_order_issues" USING btree ("issue_id");
--> statement-breakpoint
CREATE INDEX "work_order_issues_wo_fk_idx" ON "work_order_issues" USING btree ("tenant_id","wo_id");
--> statement-breakpoint
CREATE INDEX "work_order_issues_issue_fk_idx" ON "work_order_issues" USING btree ("tenant_id","issue_id");
--> statement-breakpoint
ALTER TABLE "work_order_issues" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "work_order_issues" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "work_order_issues" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
