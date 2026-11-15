-- Manufacturing, job work (backend/docs/erpnext-gap-review.md Q2; ERPNext: Subcontracting Order and Receipt): store
-- material sent to the job worker with the job's work (its store lot kept, for what comes back), the job worker's charge
-- a unit of the step's good, what each inward charged, and the job worker's bills
ALTER TABLE "job_work_challan_lines" ADD COLUMN "source" text DEFAULT 'wip' NOT NULL;--> statement-breakpoint
ALTER TABLE "job_work_challan_lines" ADD COLUMN "store_location_id" uuid;--> statement-breakpoint
ALTER TABLE "job_work_challan_lines" ADD COLUMN "mr_line_id" uuid;--> statement-breakpoint
ALTER TABLE "job_work_challan_lines" ADD CONSTRAINT "job_work_challan_lines_source" CHECK ("job_work_challan_lines"."source" in ('wip', 'store') and (("job_work_challan_lines"."source" = 'store') = ("job_work_challan_lines"."store_location_id" is not null)));--> statement-breakpoint
ALTER TABLE "job_work_challans" ADD COLUMN "rate" numeric(14, 4);--> statement-breakpoint
ALTER TABLE "job_work_challans" ADD CONSTRAINT "job_work_challans_rate" CHECK ("job_work_challans"."rate" is null or "job_work_challans"."rate" >= 0);--> statement-breakpoint
ALTER TABLE "job_work_inwards" ADD COLUMN "service_amount" numeric(14, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
CREATE TABLE "job_work_bills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"challan_id" uuid NOT NULL,
	"bill_no" text NOT NULL,
	"bill_date" date NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"tax_amount" numeric(14, 2) DEFAULT '0' NOT NULL,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	CONSTRAINT "job_work_bills_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "job_work_bills_amounts" CHECK ("job_work_bills"."amount" > 0 and "job_work_bills"."tax_amount" >= 0)
);
--> statement-breakpoint
ALTER TABLE "job_work_bills" ADD CONSTRAINT "job_work_bills_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_work_bills" ADD CONSTRAINT "job_work_bills_challan_fk" FOREIGN KEY ("tenant_id","challan_id") REFERENCES "public"."job_work_challans"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "job_work_bills_no" ON "job_work_bills" USING btree ("tenant_id","challan_id",lower("bill_no")) WHERE "job_work_bills"."cancelled_at" is null;--> statement-breakpoint
ALTER TABLE "job_work_bills" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_work_bills" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "job_work_bills" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
