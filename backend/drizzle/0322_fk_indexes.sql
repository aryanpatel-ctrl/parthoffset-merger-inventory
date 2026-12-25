-- An index for each foreign key added in baby steps 3, 7, 8 and 10 (the database's rule: every key has one it can use)
CREATE INDEX "artworks_locked_by_fk_idx" ON "artworks" USING btree ("tenant_id","locked_by");--> statement-breakpoint
CREATE INDEX "artworks_repeat_of_fk_idx" ON "artworks" USING btree ("tenant_id","repeat_of_id");--> statement-breakpoint
CREATE INDEX "process_options_glue_item_id_fk_idx" ON "process_options" USING btree ("tenant_id","glue_item_id");--> statement-breakpoint
CREATE INDEX "products_packing_item_id_fk_idx" ON "products" USING btree ("tenant_id","packing_item_id");
