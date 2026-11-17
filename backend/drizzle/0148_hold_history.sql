-- Hold history (owner 2026-11-17): each change to what a job's MR line holds is a change_log entry of kind 'hold' on
-- its MR (meta.hold: the line, item, held / short / own after and before, the cause and its document). The job's own
-- timeline reads its MRs' entries by the job (meta.hold.jobDocId). A batch's expiry is noticed once for the holds
-- (stock_batches.hold_expiry_noted: the expiry date the history has said was passed; a later expiry date is said again)
ALTER TABLE "stock_batches" ADD COLUMN "hold_expiry_noted" date;--> statement-breakpoint
CREATE INDEX "change_log_hold_job" ON "change_log" USING btree ("tenant_id", (("meta" -> 'hold' ->> 'jobDocId'))) WHERE "kind" = 'hold';
