-- Process Approval (owner 2026-12-26): one flow Details > Sent > Received > QC > Ready for the five kinds; a received
-- step is checked (QC) before its tool is Ready; rejected pieces go back for a remake, whose mistake decided there.
-- Our stock kept at a tooling vendor (blank plates, die boards, block blanks), per kind, as signed moves
ALTER TABLE "process_steps" ADD COLUMN "qc_state" text;
--> statement-breakpoint
ALTER TABLE "process_steps" ADD CONSTRAINT "process_steps_qc_state" CHECK ("process_steps"."qc_state" is null or "process_steps"."qc_state" in ('waiting', 'passed'));
--> statement-breakpoint
CREATE TABLE "process_step_qc" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"step_id" uuid NOT NULL,
	"round_no" integer NOT NULL,
	"pieces" integer NOT NULL,
	"passed" integer NOT NULL,
	"rejected" integer NOT NULL,
	"fault" text,
	"note" text,
	"decided_by" uuid,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	CONSTRAINT "process_step_qc_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "process_step_qc_counts" CHECK ("process_step_qc"."pieces" > 0 and "process_step_qc"."passed" >= 0 and "process_step_qc"."rejected" >= 0 and "process_step_qc"."passed" + "process_step_qc"."rejected" = "process_step_qc"."pieces"),
	CONSTRAINT "process_step_qc_fault" CHECK (("process_step_qc"."rejected" = 0 and "process_step_qc"."fault" is null) or ("process_step_qc"."rejected" > 0 and "process_step_qc"."fault" in ('vendor', 'ours') and length(coalesce("process_step_qc"."note", '')) >= 5)),
	CONSTRAINT "process_step_qc_note" CHECK ("process_step_qc"."note" is null or length("process_step_qc"."note") <= 500)
);
--> statement-breakpoint
CREATE TABLE "vendor_tool_stock_moves" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"quantity" integer NOT NULL,
	"what" text NOT NULL,
	"step_id" uuid,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendor_tool_stock_moves_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "vendor_tool_stock_moves_kind" CHECK ("vendor_tool_stock_moves"."kind" in ('printing_plate', 'coating_plate', 'die_drawing', 'foils', 'emboss')),
	CONSTRAINT "vendor_tool_stock_moves_what" CHECK ("vendor_tool_stock_moves"."what" in ('added', 'counted', 'used', 'returned')),
	CONSTRAINT "vendor_tool_stock_moves_quantity" CHECK ("vendor_tool_stock_moves"."quantity" <> 0 and ("vendor_tool_stock_moves"."what" not in ('added', 'returned') or "vendor_tool_stock_moves"."quantity" > 0) and ("vendor_tool_stock_moves"."what" <> 'used' or "vendor_tool_stock_moves"."quantity" < 0)),
	CONSTRAINT "vendor_tool_stock_moves_step" CHECK (("vendor_tool_stock_moves"."what" in ('used', 'returned')) = ("vendor_tool_stock_moves"."step_id" is not null)),
	CONSTRAINT "vendor_tool_stock_moves_note" CHECK ("vendor_tool_stock_moves"."note" is null or length("vendor_tool_stock_moves"."note") <= 500)
);
--> statement-breakpoint
ALTER TABLE "process_step_qc" ADD CONSTRAINT "process_step_qc_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "process_step_qc" ADD CONSTRAINT "process_step_qc_step_fk" FOREIGN KEY ("tenant_id","step_id") REFERENCES "public"."process_steps"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "process_step_qc" ADD CONSTRAINT "process_step_qc_by_fk" FOREIGN KEY ("tenant_id","decided_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "vendor_tool_stock_moves" ADD CONSTRAINT "vendor_tool_stock_moves_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "vendor_tool_stock_moves" ADD CONSTRAINT "vendor_tool_stock_moves_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "vendor_tool_stock_moves" ADD CONSTRAINT "vendor_tool_stock_moves_step_fk" FOREIGN KEY ("tenant_id","step_id") REFERENCES "public"."process_steps"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "vendor_tool_stock_moves" ADD CONSTRAINT "vendor_tool_stock_moves_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "process_step_qc_step" ON "process_step_qc" USING btree ("tenant_id","step_id");
--> statement-breakpoint
CREATE INDEX "process_step_qc_by_fk_idx" ON "process_step_qc" USING btree ("tenant_id","decided_by");
--> statement-breakpoint
CREATE INDEX "vendor_tool_stock_moves_vendor" ON "vendor_tool_stock_moves" USING btree ("tenant_id","supplier_id","kind");
--> statement-breakpoint
CREATE INDEX "vendor_tool_stock_moves_step" ON "vendor_tool_stock_moves" USING btree ("tenant_id","step_id");
--> statement-breakpoint
CREATE INDEX "vendor_tool_stock_moves_by_fk_idx" ON "vendor_tool_stock_moves" USING btree ("tenant_id","created_by");
--> statement-breakpoint
ALTER TABLE "process_step_qc" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "process_step_qc" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "process_step_qc" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "vendor_tool_stock_moves" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "vendor_tool_stock_moves" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "vendor_tool_stock_moves" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
