-- The floor confirms what arrived (owner 2026-12-13, the workflow PDF: "receiver confirms actual qty; short handover
-- posts only what arrived and leaves the rest open"). Setting stock.issue_receiver_confirms: an issued slip then waits for
-- the floor's Confirm receipt; what did not arrive goes back to the lot it left and its MR line needs it again
ALTER TABLE "material_issues" ADD COLUMN "needs_receipt" boolean NOT NULL DEFAULT false;--> statement-breakpoint
ALTER TABLE "material_issues" ADD COLUMN "received_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "material_issues" ADD COLUMN "received_by" uuid;--> statement-breakpoint
ALTER TABLE "material_issues" ADD COLUMN "receive_note" text;--> statement-breakpoint
ALTER TABLE "material_issues" ADD CONSTRAINT "material_issues_received_by_fk" FOREIGN KEY ("tenant_id", "received_by") REFERENCES "users"("tenant_id", "id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "material_issues_received_by_fk_idx" ON "material_issues" USING btree ("tenant_id", "received_by");--> statement-breakpoint
ALTER TABLE "material_issue_lines" ADD COLUMN "received_qty" numeric(18, 3);--> statement-breakpoint
ALTER TABLE "material_issue_lines" ADD CONSTRAINT "material_issue_lines_received_qty" CHECK ("received_qty" IS NULL OR "received_qty" >= 0);
