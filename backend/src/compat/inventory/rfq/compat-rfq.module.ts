import { Module } from '@nestjs/common';
import { IntegrationModule } from '../../../integration/integration.module';
import { RfqReminderService } from '../../../integration/messaging/rfq-reminders.service';
import { StockModule } from '../../../modules/stock/stock.module';
import { PurchasingModule } from '../../../modules/purchasing/purchasing.module';
import { MastersModule } from '../../../modules/masters/masters.module';
import { ProductionModule } from '../../../modules/production/production.module';
import { CompatEarlierRfqController } from './compat-earlier-rfq.controller';
import { CompatQuotationReviewController } from './compat-quotation-review.controller';
import { CompatRfqActivityController, CompatWhatsAppSwitchController } from './compat-rfq-activity.controller';
import { CompatRfqController } from './compat-rfq.controller';
import { EarlierQuotesView } from './earlier-quotes-view';
import { CompatRfqReader } from './rfq-reader';

/**
 * Phase S2, rfq: Vendor RFQs (/inventory/rfq, its "Waiting to buy" rows, quotes, supplier links), quotation reviews
 * (/inventory/quotation-review), their activity (/inventory/activity/rfq|quotationReview/:docId) and the WhatsApp
 * switch the send dialogs read (/inventory/whatsapp/enabled), on the platform's RFQ, review and list services (see
 * ../compat-inventory.module.ts). RfqReminderService (the RFQ's reminders by hand) is the integration layer's own,
 * stateless: provided here too, as IntegrationModule does not export it.
 */
@Module({
  imports: [StockModule, PurchasingModule, MastersModule, IntegrationModule, ProductionModule],
  controllers: [CompatRfqController, CompatQuotationReviewController, CompatEarlierRfqController, CompatRfqActivityController, CompatWhatsAppSwitchController],
  providers: [CompatRfqReader, RfqReminderService, EarlierQuotesView],
})
export class CompatRfqModule {}
