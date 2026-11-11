import { Module } from '@nestjs/common';
import { MastersModule } from '../../../modules/masters/masters.module';
import { StockModule } from '../../../modules/stock/stock.module';
import { CompatInkController, CompatPaperController } from './compat-items.controller';
import { CompatOtherItemsController } from './compat-other-items.controller';
import { CompatSupplierController } from './compat-supplier.controller';
import { CompatVendorController } from './compat-vendor.controller';

/**
 * Phase S2, masters: the current screens' supplier, vendor, paper and ink & chemical paths (/compat/admin/supplier …,
 * not under /inventory) on the platform's supplier master (vendors: suppliers with the role tooling) and its one item
 * master (paper: items of type paper; ink & chemical: type ink). See ../compat-inventory.module.ts
 */
@Module({
  // Stock: an item's reorder level, the forms' minimum stock (ReorderService)
  imports: [MastersModule, StockModule],
  controllers: [CompatSupplierController, CompatVendorController, CompatOtherItemsController, CompatPaperController, CompatInkController],
  providers: [],
})
export class CompatMastersModule {}
