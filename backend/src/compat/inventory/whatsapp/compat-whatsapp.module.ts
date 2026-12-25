import { Module } from '@nestjs/common';
import { IntegrationModule } from '../../../integration/integration.module';
import { CompatWhatsAppWebController } from './compat-whatsapp-web.controller';

/** WhatsApp Web's connect / QR / groups routes for the screens (see compat-whatsapp-web.controller.ts) */
@Module({
  imports: [IntegrationModule],
  controllers: [CompatWhatsAppWebController],
})
export class CompatWhatsAppModule {}
