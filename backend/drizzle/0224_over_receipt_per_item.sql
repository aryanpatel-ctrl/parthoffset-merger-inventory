-- Over delivery / receipt allowance per item, like ERPNext (report 2026-12-01 item 20; ERPNext: Item
-- over_delivery_receipt_allowance and Stock Settings' "Role Allowed to Over Deliver/Receive"). An item may carry its own
-- %: a GRN may receive it that far above its PO line (paper bought by the Kg comes a little heavy), a dispatch may send
-- it that far above its order; null: the plant's settings (receiving.over_receipt_percent, dispatch.over_delivery_pct)
-- as today. Beyond the allowance only with the right overDeliveryReceipt_allow (ERPNext's role allowed to over
-- deliver/receive), with a reason kept in the change log. Granted to no role here: only the all-rights role (Super
-- Admin) holds it, so nobody else can exceed, as today.
--   Backfill: none (every item follows the setting).
ALTER TABLE "items" ADD COLUMN "over_delivery_receipt_allowance" numeric(9, 3);
--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_over_delivery_receipt_allowance" CHECK ("over_delivery_receipt_allowance" BETWEEN 0 AND 1000);
--> statement-breakpoint
-- A GRN received beyond the allowance keeps why, and who let it
ALTER TABLE "grns" ADD COLUMN "over_receipt_reason" text;
--> statement-breakpoint
ALTER TABLE "grns" ADD COLUMN "over_receipt_by" uuid;
--> statement-breakpoint
ALTER TABLE "grns" ADD CONSTRAINT "grns_over_receipt" CHECK (("over_receipt_reason" IS NULL) = ("over_receipt_by" IS NULL));
--> statement-breakpoint
ALTER TABLE "grns" ADD CONSTRAINT "grns_over_receipt_by_fk" FOREIGN KEY ("tenant_id", "over_receipt_by") REFERENCES "users"("tenant_id", "id");
--> statement-breakpoint
CREATE INDEX "grns_over_receipt_by_fk_idx" ON "grns" USING btree ("tenant_id", "over_receipt_by");
