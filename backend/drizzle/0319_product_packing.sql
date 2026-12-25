-- Packing by pack size (Rev3 §02 step 05, owner 2026-12-24 baby step 8): a product's packing item (its shipper carton)
-- and the pieces usually in one pack, its usual specs as its box style and UPS are. A Job Sheet row's pieces in one pack
-- (typed on the sheet, else the product's) round its pieces up into packs of that item
ALTER TABLE "products" ADD COLUMN "packing_item_id" uuid;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "pieces_per_pack" integer;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_pieces_per_pack" CHECK ("pieces_per_pack" IS NULL OR ("pieces_per_pack" >= 1 AND "pieces_per_pack" <= 100000));--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_packing_item_fk" FOREIGN KEY ("tenant_id", "packing_item_id") REFERENCES "items" ("tenant_id", "id");
