CREATE TABLE "quote_extension_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"rfq_id" uuid NOT NULL,
	"quote_doc_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"link_id" uuid,
	"contact_name" text,
	"valid_until" date NOT NULL,
	"requested_until" date NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_until" date,
	"decision_note" text,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quote_extension_requests_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "quote_extension_requests_status" CHECK ("quote_extension_requests"."status" in ('pending', 'accepted', 'refused')),
	CONSTRAINT "quote_extension_requests_decision" CHECK (("quote_extension_requests"."status" = 'pending' and "quote_extension_requests"."decided_at" is null) or ("quote_extension_requests"."status" = 'accepted' and "quote_extension_requests"."decided_until" is not null and "quote_extension_requests"."decided_at" is not null)
    or ("quote_extension_requests"."status" = 'refused' and "quote_extension_requests"."decision_note" is not null and "quote_extension_requests"."decided_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "material_requisitions" ADD COLUMN "department_id" uuid;--> statement-breakpoint
ALTER TABLE "material_requisitions" ADD COLUMN "urgency" text DEFAULT 'normal' NOT NULL;--> statement-breakpoint
ALTER TABLE "debit_notes" ADD COLUMN "charges_proposed" numeric(18, 2);--> statement-breakpoint
ALTER TABLE "debit_notes" ADD COLUMN "charges_reason" text;--> statement-breakpoint
ALTER TABLE "quote_extension_requests" ADD CONSTRAINT "quote_extension_requests_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_extension_requests" ADD CONSTRAINT "quote_extension_requests_rfq_fk" FOREIGN KEY ("tenant_id","rfq_id") REFERENCES "public"."rfqs"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_extension_requests" ADD CONSTRAINT "quote_extension_requests_doc_fk" FOREIGN KEY ("tenant_id","quote_doc_id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_extension_requests" ADD CONSTRAINT "quote_extension_requests_supplier_fk" FOREIGN KEY ("tenant_id","supplier_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_extension_requests" ADD CONSTRAINT "quote_extension_requests_link_fk" FOREIGN KEY ("tenant_id","link_id") REFERENCES "public"."rfq_supplier_links"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "quote_extension_requests_one_open" ON "quote_extension_requests" USING btree ("quote_doc_id") WHERE "quote_extension_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "quote_extension_requests_rfq" ON "quote_extension_requests" USING btree ("tenant_id","rfq_id");--> statement-breakpoint
ALTER TABLE "material_requisitions" ADD CONSTRAINT "material_requisitions_department_fk" FOREIGN KEY ("tenant_id","department_id") REFERENCES "public"."departments"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "material_requisitions_department" ON "material_requisitions" USING btree ("tenant_id","department_id");--> statement-breakpoint
ALTER TABLE "material_requisitions" ADD CONSTRAINT "material_requisitions_urgency" CHECK ("material_requisitions"."urgency" in ('normal', 'high', 'critical'));