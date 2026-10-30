CREATE TABLE "quotation_review_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"review_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"comparison" jsonb NOT NULL,
	"awards" jsonb NOT NULL,
	"sent_by" uuid,
	"sent_at" timestamp with time zone NOT NULL,
	"sent_back_by" uuid,
	"sent_back_at" timestamp with time zone DEFAULT now() NOT NULL,
	"remark" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "quotation_reviews" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "quotation_review_versions" ADD CONSTRAINT "quotation_review_versions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quotation_review_versions" ADD CONSTRAINT "quotation_review_versions_review_fk" FOREIGN KEY ("tenant_id","review_id") REFERENCES "public"."quotation_reviews"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "quotation_review_versions_no" ON "quotation_review_versions" USING btree ("review_id","version");