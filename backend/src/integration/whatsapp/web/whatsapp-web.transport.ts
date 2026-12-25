import { Env } from '../../../config/env';
import { GuardedWhatsApp, OutgoingWhatsApp, WhatsAppTransport } from '../whatsapp-transport';
import { plainTextOf } from './whatsapp-text';
import { WEB_NOT_CONNECTED, WhatsAppWebService } from './whatsapp-web.service';

/**
 * How a WhatsApp message leaves the server when WHATSAPP_TRANSPORT=web: as plain text (and the PO's PDF) through the
 * linked WhatsApp Web session, to the supplier's group when the message has one, else to its number. Not Meta's
 * approved templates, and no delivery reports come back.
 */
export class WhatsAppWebTransport implements WhatsAppTransport {
  readonly kind = 'web' as const;
  constructor(private readonly web: WhatsAppWebService, private readonly publicUrl: string) {}

  /** Set up, but nobody has scanned the code (or the link was lost): said at once, not tried and failed */
  unavailable(): string | null {
    return this.web.status().state === 'ready' ? null : WEB_NOT_CONNECTED;
  }

  async send(message: OutgoingWhatsApp): Promise<{ messageId: string | null }> {
    const messageId = await this.web.sendText({ number: message.to, groupId: message.groupId }, plainTextOf(message, this.publicUrl), message.document);
    return { messageId };
  }
}

/** The web transport, with a test server's allowed list around it (as Meta's) */
export const whatsAppWebTransportFor = (env: Env, web: WhatsAppWebService): WhatsAppTransport => {
  const transport = new WhatsAppWebTransport(web, env.PUBLIC_APP_URL as string);
  return (env.WHATSAPP_ALLOWED_RECIPIENTS ?? []).length ? new GuardedWhatsApp(transport, env.WHATSAPP_ALLOWED_RECIPIENTS) : transport;
};
