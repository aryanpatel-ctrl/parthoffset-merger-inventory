import { Module, OnModuleInit } from '@nestjs/common';
import { MULTER_MODULE_OPTIONS } from '@nestjs/platform-express/multer/files.constants';
import { ENV, Env } from '../config/env';
import { EventDispatcher } from '../core/events/event-dispatcher';
import { SettingsService } from '../core/settings/settings.service';
import { ArtworkModule } from '../modules/artwork/artwork.module';
import { PurchasingModule } from '../modules/purchasing/purchasing.module';
import { ReceivingModule } from '../modules/receiving/receiving.module';
import { StockModule } from '../modules/stock/stock.module';
import { CompanyProfileService } from './company-profile.service';
import { FILE_STORE, fileStoreFor } from './files/file-store';
import { FilesController } from './files/files.controller';
import { FilesService, uploadOptions } from './files/files.service';
import { INTEGRATION_SETTINGS } from './integration-settings';
import { MAIL_TRANSPORT, mailTransportFor } from './mail/mail-transport';
import { MessagesController, PoSupplierLinkController, PublicPoController } from './messaging/messages.controller';
import { NotificationPlanner } from './messaging/notification-planner';
import { MESSAGE_DELIVER, OutboundService, WHATSAPP_SEND_FAILED } from './messaging/outbound.service';
import { PoResendService } from './messaging/po-resend.service';
import { ArtworkFileHooks } from '../modules/artwork/artwork-file-hooks';
import { RfqReminderService } from './messaging/rfq-reminders.service';
import { DocumentPdfService } from './pdf/document-pdf.service';
import { PoViewLinkService } from './po-view-links.service';
import { ApprovalRemindersService } from './scheduler/approval-reminders.service';
import { SchedulerService } from './scheduler/scheduler.service';
import { WhatsAppWebhookController } from './whatsapp/whatsapp-webhook.controller';
import { WhatsAppWebhookService } from './whatsapp/whatsapp-webhook.service';
import { WHATSAPP_TRANSPORT, whatsAppTransportFor } from './whatsapp/whatsapp-transport';
import { WhatsAppWebService } from './whatsapp/web/whatsapp-web.service';
import { whatsAppWebTransportFor } from './whatsapp/web/whatsapp-web.transport';

/**
 * The outside world (the integration layer): the mailer and WhatsApp from business events, Meta's WhatsApp webhook
 * (delivery reports, suppliers' replies), the documents' PDFs, the supplier's PO page. Every adapter is chosen by the environment and off until it is set up. It reacts to other
 * modules' events and reads their records; it writes only its own.
 */
@Module({
  imports: [PurchasingModule, ReceivingModule, ArtworkModule, StockModule],
  controllers: [MessagesController, PublicPoController, PoSupplierLinkController, FilesController, WhatsAppWebhookController],
  providers: [
    { provide: MAIL_TRANSPORT, inject: [ENV], useFactory: (env: Env) => mailTransportFor(env) },
    WhatsAppWebService,
    // Off unless WHATSAPP_ENABLED=true; then Meta's API, WhatsApp Web (linked by QR code) or nothing: WHATSAPP_TRANSPORT
    { provide: WHATSAPP_TRANSPORT, inject: [ENV, WhatsAppWebService], useFactory: (env: Env, web: WhatsAppWebService) => (env.WHATSAPP_ENABLED === 'true' && env.WHATSAPP_TRANSPORT === 'web' ? whatsAppWebTransportFor(env, web) : whatsAppTransportFor(env)) },
    { provide: FILE_STORE, inject: [ENV], useFactory: (env: Env) => fileStoreFor(env) },
    // Upload routes read at most FILE_MAX_MB (+1 byte) of a file: a route sets only its file count
    { provide: MULTER_MODULE_OPTIONS, inject: [ENV], useFactory: (env: Env) => uploadOptions(env) },
    CompanyProfileService, OutboundService, NotificationPlanner, PoViewLinkService, DocumentPdfService, PoResendService, RfqReminderService, ApprovalRemindersService, SchedulerService, FilesService,
    WhatsAppWebhookService,
  ],
  // FilesService and PoResendService: also for the compatibility layer (src/compat: the current screens' attachments and "send again")
  exports: [MAIL_TRANSPORT, WHATSAPP_TRANSPORT, WhatsAppWebService, FILE_STORE, MULTER_MODULE_OPTIONS, OutboundService, DocumentPdfService, CompanyProfileService, SchedulerService, FilesService, PoResendService, PoViewLinkService],
})
export class IntegrationModule implements OnModuleInit {
  constructor(
    private readonly settings: SettingsService,
    private readonly events: EventDispatcher,
    private readonly planner: NotificationPlanner,
    private readonly outbound: OutboundService,
    private readonly artworkFiles: ArtworkFileHooks,
    private readonly files: FilesService,
    private readonly whatsappReports: WhatsAppWebhookService,
  ) {}

  onModuleInit(): void {
    for (const def of INTEGRATION_SETTINGS) this.settings.define(def);
    // Each business event: its messages recorded (in its transaction); each message: sent by its own event
    for (const [type, plan] of Object.entries(this.planner.plans)) this.events.on(type, 'outbound.plan', plan);
    this.events.on(MESSAGE_DELIVER, 'outbound.deliver', (ctx, e) => this.outbound.deliver(ctx, e));
    // An ArtWork's marked pages from the client's link: kept as its files
    this.artworkFiles.provide(async (ctx, artworkId, pages) => (await this.files.keepFromLink(ctx, artworkId, pages)).map((f) => f.id));
    this.events.on(WHATSAPP_SEND_FAILED, 'whatsapp.email_instead', (ctx, e) => this.whatsappReports.sendFailed(ctx, e));
  }
}
