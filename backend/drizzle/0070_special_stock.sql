-- Special stock on every lot (free: '' with the nil ref; every lot there is now is free stock)
ALTER TABLE "stock_balances" ADD COLUMN "special_stock" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_balances" ADD COLUMN "special_ref" uuid DEFAULT '00000000-0000-0000-0000-000000000000' NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "special_stock" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "special_ref" uuid DEFAULT '00000000-0000-0000-0000-000000000000' NOT NULL;--> statement-breakpoint
DROP INDEX "stock_movements_lot";--> statement-breakpoint
ALTER TABLE "stock_balances" DROP CONSTRAINT "stock_balances_tenant_id_storage_location_id_item_id_batch_stock_type_pk";--> statement-breakpoint
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_tenant_id_storage_location_id_item_id_batch_stock_type_special_stock_special_ref_pk" PRIMARY KEY("tenant_id","storage_location_id","item_id","batch","stock_type","special_stock","special_ref");--> statement-breakpoint
CREATE INDEX "stock_movements_lot" ON "stock_movements" USING btree ("tenant_id","storage_location_id","item_id","batch","stock_type","special_stock","special_ref","moment");--> statement-breakpoint
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_special" CHECK (("stock_balances"."special_stock" = '' and "stock_balances"."special_ref" = '00000000-0000-0000-0000-000000000000') or ("stock_balances"."special_stock" in ('job', 'vendor', 'order') and "stock_balances"."special_ref" <> '00000000-0000-0000-0000-000000000000'));--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_special" CHECK (("stock_movements"."special_stock" = '' and "stock_movements"."special_ref" = '00000000-0000-0000-0000-000000000000') or ("stock_movements"."special_stock" in ('job', 'vendor', 'order') and "stock_movements"."special_ref" <> '00000000-0000-0000-0000-000000000000'));
