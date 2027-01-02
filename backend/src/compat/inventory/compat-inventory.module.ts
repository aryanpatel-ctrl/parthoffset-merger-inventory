import { Module } from '@nestjs/common';
import { CompatMastersModule } from './masters/compat-masters.module';
import { CompatMrModule } from './mr/compat-mr.module';
import { CompatPoModule } from './po/compat-po.module';
import { CompatReceivingModule } from './receiving/compat-receiving.module';
import { CompatRfqModule } from './rfq/compat-rfq.module';
import { CompatWhatsAppModule } from './whatsapp/compat-whatsapp.module';
import { CompatStockModule } from './stock/compat-stock.module';
import { CompatInventoryDeskModule } from './desk/compat-inventory-desk.module';

/**
 * Phase S2: the current screens' inventory paths (/compat/admin/inventory/…, and the masters the inventory forms read:
 * supplier, paper, ink-and-chemical, vendor) on the platform's inventory and masters services. One module per area,
 * each with its own controllers and its mappings (row in → the current app's row out) next to them; what they share
 * (the default organisation, ids, populated users and suppliers) is in ./shared.ts.
 *   mr         material requisitions and the Review queue
 *   rfq        RFQs, quotes, supplier links, quotation reviews
 *   po         purchase orders, supplier terms, document attachments (MR, RFQ, PO)
 *   receiving  gate entries, GRNs, QC, purchase returns, debit notes
 *   stock      stock, ledger, locations, adjustments, transfers, issues, low stock / reorder, inventory settings
 *   desk       the five inventory pages (Material Needs, Buying, Receiving, Store Work, Stock)
 *   masters    suppliers, paper, ink & chemicals, vendors (the platform's one item master and supplier master)
 */
@Module({
  imports: [CompatMrModule, CompatRfqModule, CompatWhatsAppModule, CompatPoModule, CompatReceivingModule, CompatStockModule, CompatMastersModule, CompatInventoryDeskModule],
})
export class CompatInventoryModule {}
