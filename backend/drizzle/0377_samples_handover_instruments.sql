-- Manufacturing gaps, second part (owner 2027-01-01): a sample job before the full run with the customer's word on it,
-- goods that go from one job worker straight to the next, the drying time after a process, the QC instruments with
-- their calibration dates
ALTER TABLE "work_orders" ADD COLUMN "sample" boolean DEFAULT false NOT NULL, ADD COLUMN "sample_result" text, ADD COLUMN "sample_by" text, ADD COLUMN "sample_on" date, ADD COLUMN "sample_note" text;
--> statement-breakpoint
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_sample" CHECK ((not "work_orders"."sample" or "work_orders"."make_up_of" is not null) and ("work_orders"."sample" or "work_orders"."sample_result" is null)
		and ("work_orders"."sample_result" is null or "work_orders"."sample_result" in ('approved', 'changes')) and ("work_orders"."sample_result" is null) = ("work_orders"."sample_by" is null) and ("work_orders"."sample_result" is null) = ("work_orders"."sample_on" is null)
		and ("work_orders"."sample_by" is null or length("work_orders"."sample_by") between 2 and 120) and ("work_orders"."sample_note" is null or length("work_orders"."sample_note") <= 500));
--> statement-breakpoint
ALTER TABLE "job_work_receipts" ADD COLUMN "stays" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "job_work_orders" ADD COLUMN "from_jwo_id" uuid, ADD COLUMN "came_here_qty" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "job_work_orders" ADD CONSTRAINT "job_work_orders_handover" CHECK ("job_work_orders"."came_here_qty" >= 0 and ("job_work_orders"."from_jwo_id" is null or "job_work_orders"."from_jwo_id" <> "job_work_orders"."id"));
--> statement-breakpoint
ALTER TABLE "job_work_orders" ADD CONSTRAINT "job_work_orders_from_fk" FOREIGN KEY ("tenant_id","from_jwo_id") REFERENCES "public"."job_work_orders"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "job_work_orders_from_fk_idx" ON "job_work_orders" USING btree ("tenant_id","from_jwo_id");
--> statement-breakpoint
ALTER TABLE "operation_types" ADD COLUMN "wait_minutes" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "operation_types" ADD CONSTRAINT "operation_types_wait" CHECK ("operation_types"."wait_minutes" between 0 and 10080);
--> statement-breakpoint
CREATE TABLE "qc_instruments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"calibrated_on" date,
	"due_on" date,
	"certificate_no" text,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "qc_instruments_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "qc_instruments_status" CHECK ("qc_instruments"."status" in (0, 1)),
	CONSTRAINT "qc_instruments_dates" CHECK ("qc_instruments"."due_on" is null or "qc_instruments"."calibrated_on" is null or "qc_instruments"."due_on" >= "qc_instruments"."calibrated_on"),
	CONSTRAINT "qc_instruments_texts" CHECK (length("qc_instruments"."code") between 1 and 40 and length("qc_instruments"."name") between 2 and 80 and ("qc_instruments"."certificate_no" is null or length("qc_instruments"."certificate_no") <= 80))
);
--> statement-breakpoint
ALTER TABLE "qc_instruments" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "qc_instruments" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "qc_instruments" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "qc_instruments" ADD CONSTRAINT "qc_instruments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "qc_instruments_code" ON "qc_instruments" USING btree ("tenant_id",lower("code"));
--> statement-breakpoint
ALTER TABLE "qc_check_list_parameters" ADD COLUMN "instrument_id" uuid;
--> statement-breakpoint
ALTER TABLE "qc_check_list_parameters" ADD CONSTRAINT "qc_check_list_parameters_instrument_fk" FOREIGN KEY ("tenant_id","instrument_id") REFERENCES "public"."qc_instruments"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "qc_check_list_parameters_instrument_fk_idx" ON "qc_check_list_parameters" USING btree ("tenant_id","instrument_id");

--> statement-breakpoint
CREATE TRIGGER "qc_instruments_updated_at" BEFORE UPDATE ON "qc_instruments" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
