CREATE TABLE "machines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"machine_type" text,
	"plate_type" text,
	"plate_length_mm" numeric(10, 2),
	"plate_width_mm" numeric(10, 2),
	"gripper_mm" numeric(10, 2),
	"department" text,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "machines_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "machines_plate_size" CHECK (("machines"."plate_length_mm" is null) = ("machines"."plate_width_mm" is null) and coalesce("machines"."plate_length_mm", 1) > 0 and coalesce("machines"."plate_width_mm", 1) > 0),
	CONSTRAINT "machines_gripper" CHECK ("machines"."gripper_mm" is null or "machines"."gripper_mm" >= 0)
);
--> statement-breakpoint
CREATE TABLE "tools" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"client_id" uuid,
	"product_id" uuid,
	"artwork_number" text,
	"supplier_id" uuid,
	"ups" integer,
	"die_type" text,
	"reference" text,
	"remark" text,
	"source_step_id" uuid,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tools_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "tools_kind" CHECK ("tools"."kind" in ('offset_die', 'emboss_block', 'foils_block')),
	CONSTRAINT "tools_for" CHECK ("tools"."product_id" is not null or "tools"."artwork_number" is not null),
	CONSTRAINT "tools_ups" CHECK ("tools"."ups" is null or "tools"."ups" > 0),
	CONSTRAINT "tools_die_type" CHECK ("tools"."die_type" is null or "tools"."kind" = 'offset_die')
);
--> statement-breakpoint
CREATE TABLE "process_step_responses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"step_id" uuid NOT NULL,
	"round_id" uuid NOT NULL,
	"token_id" uuid NOT NULL,
	"email" text NOT NULL,
	"answer" text NOT NULL,
	"message" text NOT NULL,
	"attachment_url" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "process_step_responses_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "process_step_responses_answer" CHECK ("process_step_responses"."answer" in ('ready', 'needs_change'))
);
--> statement-breakpoint
CREATE TABLE "process_step_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"step_id" uuid NOT NULL,
	"round_id" uuid NOT NULL,
	"decision" text NOT NULL,
	"comments" text,
	"file_url" text,
	"decided_by" uuid,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "process_step_reviews_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "process_step_reviews_decision" CHECK ("process_step_reviews"."decision" in ('approved', 'correction_required', 'rejected'))
);
--> statement-breakpoint
CREATE TABLE "process_step_rounds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"step_id" uuid NOT NULL,
	"round_no" integer NOT NULL,
	"supplier_id" uuid,
	"supplier_name" text,
	"file_url" text NOT NULL,
	"file_name" text,
	"requirements" text,
	"snapshot" jsonb NOT NULL,
	"sent_by" uuid,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "process_step_rounds_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "process_step_rounds_no_positive" CHECK ("process_step_rounds"."round_no" > 0)
);
--> statement-breakpoint
CREATE TABLE "process_step_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"step_id" uuid NOT NULL,
	"round_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"email" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"opened_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "process_step_tokens_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "process_step_tokens_kind" CHECK ("process_step_tokens"."kind" in ('vendor', 'manual'))
);
--> statement-breakpoint
CREATE TABLE "process_steps" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"sheet_id" uuid NOT NULL,
	"artwork_id" uuid,
	"sob_id" uuid,
	"order_id" uuid,
	"supplier_id" uuid,
	"machine_id" uuid,
	"designer_id" uuid,
	"details" jsonb NOT NULL,
	"tool_id" uuid,
	"file_url" text,
	"file_name" text,
	"requirements" text,
	"current_round" integer DEFAULT 0 NOT NULL,
	"cancel_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "process_steps_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "process_steps_kind" CHECK ("process_steps"."kind" in ('printing_plate', 'coating_plate', 'die_drawing', 'foils', 'emboss')),
	CONSTRAINT "process_steps_artwork" CHECK (("process_steps"."kind" in ('foils', 'emboss')) = ("process_steps"."artwork_id" is not null)),
	CONSTRAINT "process_steps_round" CHECK ("process_steps"."current_round" >= 0)
);
--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "roles" text[] DEFAULT '{material}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "machines" ADD CONSTRAINT "machines_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tools" ADD CONSTRAINT "tools_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tools" ADD CONSTRAINT "tools_client_fk" FOREIGN KEY ("tenant_id","client_id") REFERENCES "public"."clients"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tools" ADD CONSTRAINT "tools_product_fk" FOREIGN KEY ("tenant_id","product_id") REFERENCES "public"."products"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tools" ADD CONSTRAINT "tools_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tools" ADD CONSTRAINT "tools_source_step_fk" FOREIGN KEY ("tenant_id","source_step_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_step_responses" ADD CONSTRAINT "process_step_responses_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_step_responses" ADD CONSTRAINT "process_step_responses_step_fk" FOREIGN KEY ("tenant_id","step_id") REFERENCES "public"."process_steps"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_step_responses" ADD CONSTRAINT "process_step_responses_round_fk" FOREIGN KEY ("tenant_id","round_id") REFERENCES "public"."process_step_rounds"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_step_responses" ADD CONSTRAINT "process_step_responses_token_fk" FOREIGN KEY ("tenant_id","token_id") REFERENCES "public"."process_step_tokens"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_step_reviews" ADD CONSTRAINT "process_step_reviews_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_step_reviews" ADD CONSTRAINT "process_step_reviews_step_fk" FOREIGN KEY ("tenant_id","step_id") REFERENCES "public"."process_steps"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_step_reviews" ADD CONSTRAINT "process_step_reviews_round_fk" FOREIGN KEY ("tenant_id","round_id") REFERENCES "public"."process_step_rounds"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_step_reviews" ADD CONSTRAINT "process_step_reviews_by_fk" FOREIGN KEY ("tenant_id","decided_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_step_rounds" ADD CONSTRAINT "process_step_rounds_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_step_rounds" ADD CONSTRAINT "process_step_rounds_step_fk" FOREIGN KEY ("tenant_id","step_id") REFERENCES "public"."process_steps"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_step_rounds" ADD CONSTRAINT "process_step_rounds_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_step_tokens" ADD CONSTRAINT "process_step_tokens_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_step_tokens" ADD CONSTRAINT "process_step_tokens_step_fk" FOREIGN KEY ("tenant_id","step_id") REFERENCES "public"."process_steps"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_step_tokens" ADD CONSTRAINT "process_step_tokens_round_fk" FOREIGN KEY ("tenant_id","round_id") REFERENCES "public"."process_step_rounds"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_steps" ADD CONSTRAINT "process_steps_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_steps" ADD CONSTRAINT "process_steps_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_steps" ADD CONSTRAINT "process_steps_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_steps" ADD CONSTRAINT "process_steps_sheet_fk" FOREIGN KEY ("tenant_id","sheet_id") REFERENCES "public"."job_sheets"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_steps" ADD CONSTRAINT "process_steps_artwork_fk" FOREIGN KEY ("tenant_id","artwork_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_steps" ADD CONSTRAINT "process_steps_sob_fk" FOREIGN KEY ("tenant_id","sob_id") REFERENCES "public"."sales_order_bookings"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_steps" ADD CONSTRAINT "process_steps_order_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."orders_received"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_steps" ADD CONSTRAINT "process_steps_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_steps" ADD CONSTRAINT "process_steps_machine_fk" FOREIGN KEY ("tenant_id","machine_id") REFERENCES "public"."machines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_steps" ADD CONSTRAINT "process_steps_designer_fk" FOREIGN KEY ("tenant_id","designer_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "process_steps" ADD CONSTRAINT "process_steps_tool_fk" FOREIGN KEY ("tenant_id","tool_id") REFERENCES "public"."tools"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "machines_tenant_code" ON "machines" USING btree ("tenant_id","code");--> statement-breakpoint
CREATE UNIQUE INDEX "machines_tenant_name" ON "machines" USING btree ("tenant_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "tools_tenant_kind_code" ON "tools" USING btree ("tenant_id","kind",lower("code"));--> statement-breakpoint
CREATE UNIQUE INDEX "tools_source_step" ON "tools" USING btree ("tenant_id","source_step_id");--> statement-breakpoint
CREATE INDEX "tools_tenant_product" ON "tools" USING btree ("tenant_id","kind","product_id");--> statement-breakpoint
CREATE INDEX "tools_tenant_artwork" ON "tools" USING btree ("tenant_id","kind",lower("artwork_number"));--> statement-breakpoint
CREATE INDEX "process_step_responses_round" ON "process_step_responses" USING btree ("tenant_id","round_id");--> statement-breakpoint
CREATE UNIQUE INDEX "process_step_reviews_one_per_round" ON "process_step_reviews" USING btree ("round_id");--> statement-breakpoint
CREATE UNIQUE INDEX "process_step_rounds_no" ON "process_step_rounds" USING btree ("step_id","round_no");--> statement-breakpoint
CREATE UNIQUE INDEX "process_step_tokens_hash" ON "process_step_tokens" USING btree ("tenant_id","token_hash");--> statement-breakpoint
CREATE INDEX "process_step_tokens_round" ON "process_step_tokens" USING btree ("tenant_id","round_id");--> statement-breakpoint
CREATE INDEX "process_steps_sheet" ON "process_steps" USING btree ("tenant_id","sheet_id","kind");--> statement-breakpoint
CREATE INDEX "process_steps_tool" ON "process_steps" USING btree ("tenant_id","tool_id");--> statement-breakpoint
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_roles" CHECK (cardinality("suppliers"."roles") > 0 and "suppliers"."roles" <@ array['material', 'tooling']::text[]);