-- Owner 2026-11-26: an outside step goes as on the floor: Send to job worker makes a DRAFT challan (nothing moves); its
-- Submit sends the goods; an inward brings them back and waits for its QC; QC accepts (the step's good) or rejects
-- (back to the job worker on a rework challan, or waste). The pieces of the step a challan carries (its input unit).
ALTER TABLE "job_work_challans" ADD COLUMN "pieces" numeric(18, 3);--> statement-breakpoint
ALTER TABLE "job_work_challans" ADD COLUMN "kind" text DEFAULT 'send' NOT NULL;--> statement-breakpoint
ALTER TABLE "job_work_challans" ADD COLUMN "parent_id" uuid;--> statement-breakpoint
ALTER TABLE "job_work_challans" ADD COLUMN "submitted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "job_work_challans" ADD CONSTRAINT "job_work_challans_kind" CHECK ("job_work_challans"."kind" in ('send', 'rework'));--> statement-breakpoint
ALTER TABLE "job_work_challans" ADD CONSTRAINT "job_work_challans_pieces" CHECK ("job_work_challans"."pieces" is null or "job_work_challans"."pieces" > 0);--> statement-breakpoint
UPDATE "job_work_challans" SET "submitted_at" = "created_at" WHERE "material_doc_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "job_work_inwards" ADD COLUMN "received" numeric(18, 3);--> statement-breakpoint
ALTER TABLE "job_work_inwards" ADD COLUMN "qc_status" text DEFAULT 'accepted' NOT NULL;--> statement-breakpoint
ALTER TABLE "job_work_inwards" ADD COLUMN "accepted" numeric(18, 3);--> statement-breakpoint
ALTER TABLE "job_work_inwards" ADD COLUMN "rejected" numeric(18, 3);--> statement-breakpoint
ALTER TABLE "job_work_inwards" ADD COLUMN "rejected_as" text;--> statement-breakpoint
ALTER TABLE "job_work_inwards" ADD COLUMN "qc_reason" text;--> statement-breakpoint
ALTER TABLE "job_work_inwards" ADD COLUMN "qc_by" uuid;--> statement-breakpoint
ALTER TABLE "job_work_inwards" ADD COLUMN "qc_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "job_work_inwards" ADD COLUMN "rework_id" uuid;--> statement-breakpoint
ALTER TABLE "job_work_inwards" ADD CONSTRAINT "job_work_inwards_qc" CHECK ("job_work_inwards"."qc_status" in ('pending', 'accepted', 'rejected', 'partly') and ("job_work_inwards"."rejected_as" is null or "job_work_inwards"."rejected_as" in ('rework', 'waste')));
