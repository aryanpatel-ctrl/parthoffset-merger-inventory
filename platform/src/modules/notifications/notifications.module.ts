import { Module, OnModuleInit } from '@nestjs/common';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';

/**
 * Notifications (integration: event handlers): the per-user in-app inbox, fed from business events through the
 * outbox (which event notifies whom: domain/notification-rules.ts). It writes only its own table; the documents it
 * names are read, never changed. No email or WhatsApp is sent here (the mailer reacts to the same events).
 */
@Module({
  controllers: [NotificationsController],
  providers: [NotificationsService],
  exports: [NotificationsService],
})
export class NotificationsModule implements OnModuleInit {
  constructor(private readonly inbox: NotificationsService) {}

  onModuleInit(): void {
    this.inbox.register();
  }
}
