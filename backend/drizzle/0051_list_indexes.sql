CREATE INDEX "material_requisitions_list" ON "material_requisitions" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "purchase_orders_list" ON "purchase_orders" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "purchase_orders_review" ON "purchase_orders" USING btree ("tenant_id","review_id");--> statement-breakpoint
CREATE INDEX "purchase_orders_rfq" ON "purchase_orders" USING btree ("tenant_id","rfq_id");--> statement-breakpoint
CREATE INDEX "quotation_reviews_list" ON "quotation_reviews" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "quotation_reviews_rfq" ON "quotation_reviews" USING btree ("tenant_id","rfq_id");--> statement-breakpoint
CREATE INDEX "rfqs_list" ON "rfqs" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "debit_notes_list" ON "debit_notes" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "grns_list" ON "grns" USING btree ("tenant_id","receipt_date","created_at");--> statement-breakpoint
CREATE INDEX "purchase_returns_list" ON "purchase_returns" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "stock_adjustments_list" ON "stock_adjustments" USING btree ("tenant_id","posting_date","created_at");--> statement-breakpoint
CREATE INDEX "stock_counts_list" ON "stock_counts" USING btree ("tenant_id","count_date","created_at");