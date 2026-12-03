import { Module } from '@nestjs/common';
import { MastersModule } from '../../../modules/masters/masters.module';
import { StockModule } from '../../../modules/stock/stock.module';
import { CompatInkController, CompatPaperController } from './compat-items.controller';
import { CompatOtherItemsController } from './compat-other-items.controller';
import { CompatSupplierController } from './compat-supplier.controller';
import { CompatJobWorkerController } from './compat-job-worker.controller';
import { CompatUnitConversionsController } from './compat-unit-conversions.controller';
import { CompatUnitsController } from './compat-units.controller';
import { CompatVendorController } from './compat-vendor.controller';
import {
  CompatHsnCodesController, CompatItemAttributesController, CompatItemGroupsController, CompatItemPricesController, CompatItemTaxTemplatesController, CompatItemTemplatesController,
  CompatPriceListsController,
} from './compat-item-masters.controller';
import { CompatAddressContactsController, CompatPaymentTermsController, CompatPaymentTermsTemplatesController } from './compat-party-masters.controller';
import { CompatMachineTypesController } from './compat-machine-types.controller';
import { CompatHolidayListsController } from './compat-holiday-lists.controller';

/**
 * Phase S2, masters: the current screens' supplier, vendor, paper and ink & chemical paths (/compat/admin/supplier …,
 * not under /inventory) on the platform's supplier master (vendors: suppliers with the role tooling) and its one item
 * master (paper: items of type paper; ink & chemical: type ink). See ../compat-inventory.module.ts
 */
@Module({
  // Stock: an item's reorder level, the forms' minimum stock (ReorderService)
  imports: [MastersModule, StockModule],
  // Master › Units: the units of measure every unit box offers (UnitsService); Master › Unit Conversions beside it
  // The item master's own masters (report 2026-12-01): Paper Quality, Paper Mill, HSN Codes, Item Groups
  controllers: [CompatSupplierController, CompatJobWorkerController, CompatVendorController, CompatOtherItemsController, CompatPaperController, CompatInkController, CompatUnitsController, CompatUnitConversionsController,
    CompatItemAttributesController, CompatItemTemplatesController, CompatItemTaxTemplatesController, CompatHsnCodesController, CompatItemGroupsController, CompatPriceListsController,
    CompatItemPricesController,
    // The parties' own masters (report 2026-12-01 items 12, 13, as ERPNext): Payment Term, Payment Terms Template, Address & Contacts
    CompatPaymentTermsController, CompatPaymentTermsTemplatesController, CompatAddressContactsController,
    // Master › Machine Types (report 2026-12-01 item 10)
    CompatMachineTypesController,
    // Master › Holiday List (report 2026-12-01 item 22; ERPNext: Holiday List)
    CompatHolidayListsController],
  providers: [],
})
export class CompatMastersModule {}
