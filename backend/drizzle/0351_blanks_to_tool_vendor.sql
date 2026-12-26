-- Our blanks (plates, boards, block blanks) reach a tooling vendor two ways (owner 2026-12-26, both kept): out of our
-- store on a stock transfer of purpose send_to_vendor (its challan), or straight from the supplier on a PO that says
-- deliver to this vendor (its GRN puts the accepted goods in the vendor's count)
ALTER TABLE "stock_transfers" ADD COLUMN "to_supplier_id" uuid;
--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD COLUMN "vendor_stock_kind" text;
--> statement-breakpoint
ALTER TABLE "stock_transfers" DROP CONSTRAINT "stock_transfers_purpose";
--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_purpose" CHECK ("purpose" in ('putaway', 'transfer', 'release_from_quarantine', 'scrap', 'send_to_vendor'));
--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_vendor" CHECK (case when "purpose" = 'send_to_vendor' then "to_supplier_id" is not null and "vendor_stock_kind" is not null and "to_location_id" is null else "to_supplier_id" is null and "vendor_stock_kind" is null end);
--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_vendor_kind" CHECK ("vendor_stock_kind" in ('printing_plate', 'coating_plate', 'die_drawing', 'foils', 'emboss'));
--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_to_supplier_fk" FOREIGN KEY ("tenant_id", "to_supplier_id") REFERENCES "suppliers"("tenant_id", "id");
--> statement-breakpoint
CREATE INDEX "stock_transfers_to_supplier_fk_idx" ON "stock_transfers" ("tenant_id", "to_supplier_id");
--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD COLUMN "deliver_to_supplier_id" uuid;
--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD COLUMN "deliver_to_kind" text;
--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_deliver_to" CHECK (("deliver_to_supplier_id" is null) = ("deliver_to_kind" is null) and ("deliver_to_kind" is null or "deliver_to_kind" in ('printing_plate', 'coating_plate', 'die_drawing', 'foils', 'emboss')));
--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_deliver_to_fk" FOREIGN KEY ("tenant_id", "deliver_to_supplier_id") REFERENCES "suppliers"("tenant_id", "id");
--> statement-breakpoint
CREATE INDEX "purchase_orders_deliver_to_fk_idx" ON "purchase_orders" ("tenant_id", "deliver_to_supplier_id");
--> statement-breakpoint
ALTER TABLE "grns" ADD COLUMN "vendor_doc_id" uuid;
--> statement-breakpoint
ALTER TABLE "grns" ADD CONSTRAINT "grns_vendor_doc_fk" FOREIGN KEY ("tenant_id", "vendor_doc_id") REFERENCES "documents"("tenant_id", "id");
--> statement-breakpoint
CREATE INDEX "grns_vendor_doc_fk_idx" ON "grns" ("tenant_id", "vendor_doc_id");
--> statement-breakpoint
ALTER TABLE "vendor_tool_stock_moves" ADD COLUMN "doc_id" uuid;
--> statement-breakpoint
ALTER TABLE "vendor_tool_stock_moves" ADD CONSTRAINT "vendor_tool_stock_moves_doc_fk" FOREIGN KEY ("tenant_id", "doc_id") REFERENCES "documents"("tenant_id", "id");
--> statement-breakpoint
CREATE INDEX "vendor_tool_stock_moves_doc_fk_idx" ON "vendor_tool_stock_moves" ("tenant_id", "doc_id");
--> statement-breakpoint
ALTER TABLE "vendor_tool_stock_moves" DROP CONSTRAINT "vendor_tool_stock_moves_what";
--> statement-breakpoint
ALTER TABLE "vendor_tool_stock_moves" ADD CONSTRAINT "vendor_tool_stock_moves_what" CHECK ("what" in ('added', 'counted', 'used', 'returned', 'taken_back'));
--> statement-breakpoint
ALTER TABLE "vendor_tool_stock_moves" DROP CONSTRAINT "vendor_tool_stock_moves_quantity";
--> statement-breakpoint
ALTER TABLE "vendor_tool_stock_moves" ADD CONSTRAINT "vendor_tool_stock_moves_quantity" CHECK ("quantity" <> 0 and ("what" not in ('added', 'returned') or "quantity" > 0) and ("what" not in ('used', 'taken_back') or "quantity" < 0));
--> statement-breakpoint
ALTER TABLE "vendor_tool_stock_moves" ADD CONSTRAINT "vendor_tool_stock_moves_doc" CHECK (("what" <> 'taken_back' or "doc_id" is not null) and ("doc_id" is null or "what" in ('added', 'taken_back')));
--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_movement_type";
--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_movement_type" CHECK ("movement_type" in ('opening', 'receipt', 'issue', 'issue_return', 'return_supplier', 'scrap', 'adjustment_in', 'adjustment_out', 'revaluation', 'material_receipt', 'material_issue', 'repack_out', 'repack_in', 'repack_finished', 'receipt_count_more', 'receipt_count_less', 'transfer', 'to_tool_vendor', 'issue_to_job', 'return_from_job', 'used_by_job', 'to_job_worker', 'back_from_job_worker', 'supply_to_job_worker', 'supplied_back_to_store', 'used_at_job_worker', 'production_receipt', 'fg_qc', 'delivery', 'scrap_receipt', 'scrap_sale', 'fg_write_off', 'fg_to_order', 'customer_return', 'fg_release', 'to_rework', 'from_rework'));
