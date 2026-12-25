-- The tool cycle (owner 2026-12-24, step 2 of backend/docs/manufacturing-plan-2026-12-24.md; the PDF
-- Job_Sheet_to_Shop_Floor_Flow, pages 3 and 19): plates, dies and blocks are tracked by ID through
-- Inspect > Ready > Issued > Returned (to Inspect) > Inspect, with their usage count, drawing revision, location and
-- condition. A damaged tool is blocked until it is repaired and inspected again; an obsolete one is retired (made
-- inactive). Every move is kept in tool_moves (the app adds, never changes).
-- Tools already in the master are in use: they start Ready. A tool made from now starts as the setting
-- tools.received_inspection says (default: Inspect).
ALTER TABLE "tools" ADD COLUMN "condition" text DEFAULT 'ready' NOT NULL;
--> statement-breakpoint
ALTER TABLE "tools" ADD COLUMN "revision" text;
--> statement-breakpoint
ALTER TABLE "tools" ADD COLUMN "location" text;
--> statement-breakpoint
ALTER TABLE "tools" ADD COLUMN "usage_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "tools" ADD COLUMN "issued_to" text;
--> statement-breakpoint
ALTER TABLE "tools" ADD COLUMN "issued_doc_id" uuid;
--> statement-breakpoint
ALTER TABLE "tools" ADD COLUMN "issued_at" timestamp with time zone;
--> statement-breakpoint
UPDATE "tools" SET "condition" = 'retired' WHERE "status" = 0;
--> statement-breakpoint
ALTER TABLE "tools" ADD CONSTRAINT "tools_condition" CHECK ("tools"."condition" in ('inspect', 'ready', 'issued', 'damaged', 'retired'));
--> statement-breakpoint
ALTER TABLE "tools" ADD CONSTRAINT "tools_usage_count" CHECK ("tools"."usage_count" >= 0);
--> statement-breakpoint
ALTER TABLE "tools" ADD CONSTRAINT "tools_issued" CHECK (("tools"."condition" = 'issued') = ("tools"."issued_at" is not null));
--> statement-breakpoint
ALTER TABLE "tools" ADD CONSTRAINT "tools_retired_inactive" CHECK (("tools"."condition" = 'retired') = ("tools"."status" = 0));
--> statement-breakpoint
ALTER TABLE "tools" ADD CONSTRAINT "tools_issued_doc_fk" FOREIGN KEY ("tenant_id","issued_doc_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "tools_issued_doc_id_fk_idx" ON "tools" USING btree ("tenant_id","issued_doc_id");
--> statement-breakpoint
CREATE INDEX "tools_tenant_condition" ON "tools" USING btree ("tenant_id","condition");
--> statement-breakpoint
CREATE TABLE "tool_moves" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"tool_id" uuid NOT NULL,
	"action" text NOT NULL,
	"from_condition" text,
	"to_condition" text NOT NULL,
	"issued_to" text,
	"doc_id" uuid,
	"supplier_id" uuid,
	"uses" integer,
	"note" text,
	"by" uuid,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tool_moves_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "tool_moves_action" CHECK ("tool_moves"."action" in ('registered', 'issue', 'return', 'inspect_ok', 'inspect_damaged', 'repaired', 'retire', 'reinstate')),
	CONSTRAINT "tool_moves_uses" CHECK ("tool_moves"."uses" is null or "tool_moves"."uses" > 0)
);
--> statement-breakpoint
ALTER TABLE "tool_moves" ADD CONSTRAINT "tool_moves_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "tool_moves" ADD CONSTRAINT "tool_moves_tool_fk" FOREIGN KEY ("tenant_id","tool_id") REFERENCES "public"."tools"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "tool_moves" ADD CONSTRAINT "tool_moves_doc_fk" FOREIGN KEY ("tenant_id","doc_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "tool_moves" ADD CONSTRAINT "tool_moves_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "tool_moves" ADD CONSTRAINT "tool_moves_by_fk" FOREIGN KEY ("tenant_id","by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "tool_moves_tool" ON "tool_moves" USING btree ("tenant_id","tool_id","at");
--> statement-breakpoint
CREATE INDEX "tool_moves_doc_fk_idx" ON "tool_moves" USING btree ("tenant_id","doc_id");
--> statement-breakpoint
CREATE INDEX "tool_moves_supplier_fk_idx" ON "tool_moves" USING btree ("tenant_id","supplier_id");
--> statement-breakpoint
CREATE INDEX "tool_moves_by_fk_idx" ON "tool_moves" USING btree ("tenant_id","by");
--> statement-breakpoint
ALTER TABLE "tool_moves" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "tool_moves" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "tool_moves" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
