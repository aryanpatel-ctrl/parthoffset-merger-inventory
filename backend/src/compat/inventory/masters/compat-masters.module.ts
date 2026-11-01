import { Module } from '@nestjs/common';
import { MastersModule } from '../../../modules/masters/masters.module';
import { CompatInkController, CompatPaperController } from './compat-items.controller';
import { CompatSupplierController } from './compat-supplier.controller';
import { CompatVendorController } from './compat-vendor.controller';

/**
 * Phase S2, masters: the current screens' supplier, vendor, paper and ink & chemical paths (/compat/admin/supplier …,
 * not under /inventory) on the platform's supplier master (vendors: suppliers with the role tooling) and its one item
 * master (paper: items of type paper; ink & chemical: type ink). See ../compat-inventory.module.ts
 */
@Module({
  imports: [MastersModule],
  controllers: [CompatSupplierController, CompatVendorController, CompatPaperController, CompatInkController],
  providers: [],
})
export class CompatMastersModule {}
