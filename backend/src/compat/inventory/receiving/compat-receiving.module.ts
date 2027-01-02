import { Module } from '@nestjs/common';
import { InventoryDeskModule } from '../../../modules/inventory-desk/inventory-desk.module';
import { PurchasingModule } from '../../../modules/purchasing/purchasing.module';
import { ReceivingModule } from '../../../modules/receiving/receiving.module';
import { IntegrationModule } from '../../../integration/integration.module';
import { CompatDebitNoteController } from './compat-debit-note.controller';
import { CompatGateEntryController } from './compat-gate-entry.controller';
import { CompatGrnController } from './compat-grn.controller';
import { CompatPurchaseReturnController } from './compat-purchase-return.controller';
import { CompatReceivingActivityController } from './compat-receiving-activity.controller';
import { ReceivingReader } from './receiving-reader';

/**
 * Phase S2, receiving: the current screens' gate entry (none on the platform), GRN / Quality Check, purchase return
 * and debit note paths, and their activity timelines, on the platform's receiving services (see
 * ../compat-inventory.module.ts); mappings in old-receiving.ts
 */
@Module({
  imports: [PurchasingModule, ReceivingModule, IntegrationModule, InventoryDeskModule],
  controllers: [CompatGateEntryController, CompatGrnController, CompatPurchaseReturnController, CompatDebitNoteController, CompatReceivingActivityController],
  providers: [ReceivingReader],
})
export class CompatReceivingModule {}
