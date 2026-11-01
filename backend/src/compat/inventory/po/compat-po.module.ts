import { Module } from '@nestjs/common';
import { IntegrationModule } from '../../../integration/integration.module';
import { StockModule } from '../../../modules/stock/stock.module';
import { PurchasingModule } from '../../../modules/purchasing/purchasing.module';
import { MastersModule } from '../../../modules/masters/masters.module';
import { ProductionModule } from '../../../modules/production/production.module';
import { CompatAttachmentsController, CompatPoActivityController, CompatSupplierTermsController } from './compat-po-extras.controller';
import { CompatPoController } from './compat-po.controller';

/**
 * Phase S2, po: purchase orders (/inventory/purchase-order), the PO's activity (/inventory/activity/po/:docId),
 * supplier terms (/inventory/supplier-terms: not on the platform, reads empty) and the files of MRs, RFQs and POs
 * (/inventory/attachments) on the platform's services (see ../compat-inventory.module.ts)
 */
@Module({
  imports: [StockModule, PurchasingModule, MastersModule, IntegrationModule, ProductionModule],
  controllers: [CompatPoController, CompatPoActivityController, CompatSupplierTermsController, CompatAttachmentsController],
  providers: [],
})
export class CompatPoModule {}
