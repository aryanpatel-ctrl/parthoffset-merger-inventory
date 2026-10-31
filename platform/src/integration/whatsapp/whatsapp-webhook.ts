import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Meta's WhatsApp webhook, its rules without a database (the current app's whatsapp.js isValidSignature,
 * whatsappWebhook.routes.js and whatsappMessaging.service.js applyStatus / applyIncoming):
 *  - Meta checks the address once (GET, hub.mode=subscribe with the verify token): answered with its challenge, only
 *    with the token this server was given;
 *  - every delivery (POST) is signed with the app's secret over the exact bytes received (X-Hub-Signature-256:
 *    "sha256=" and the HMAC-SHA256 in hex); without the secret, or with a wrong or missing signature, it is refused;
 *  - a delivery report moves a message forward only (sent → delivered → read; reports may come out of order, read
 *    stays read), or marks it failed with Meta's reason (once);
 *  - a supplier's message is its text, a button's text, or its kind in brackets ([image]).
 */

/**
 * The integration module's own events from the webhook: a supplier wrote on WhatsApp about an RFQ or a PO (its buyer
 * is told: the inbox and an email; { number, supplierId, supplierName, name, from, text, messageId }); a WhatsApp-only
 * RFQ message or PO that Meta could not deliver is emailed instead, once (the current app's onWhatsAppStatus)
 */
export const RFQ_WHATSAPP_REPLY = 'RFQ.whatsapp_reply';
export const PO_WHATSAPP_REPLY = 'PO.whatsapp_reply';
export const RFQ_WHATSAPP_FAILED = 'RFQ.whatsapp_failed';
export const PO_WHATSAPP_FAILED = 'PO.whatsapp_failed';

/** The challenge to answer Meta's check with, or null (refused: wrong mode, wrong or no token, none set here) */
export const verifyChallenge = (query: Record<string, unknown>, verifyToken: string | undefined): string | null => {
  const expected = (verifyToken ?? '').trim();
  if (!expected || query['hub.mode'] !== 'subscribe' || query['hub.verify_token'] !== expected) return null;
  const challenge = query['hub.challenge'];
  return typeof challenge === 'string' ? challenge : '';
};

/** The signature Meta puts on a delivery: "sha256=" and the HMAC-SHA256 of the exact bytes with the app secret */
export const signatureOf = (rawBody: Buffer, appSecret: string): string => `sha256=${createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;

/** Whether a delivery really comes from Meta (compared in constant time); false without the secret, the body or the header */
export const isValidSignature = (rawBody: Buffer | undefined, header: unknown, appSecret: string | undefined): boolean => {
  const secret = (appSecret ?? '').trim();
  if (!secret || !rawBody || !rawBody.length || typeof header !== 'string' || !header) return false;
  const a = Buffer.from(signatureOf(rawBody, secret));
  const b = Buffer.from(header);
  return a.length === b.length && timingSafeEqual(a, b);
};

/** The steps of a delivery, in order (failed stands apart) */
export const DELIVERY_ORDER: Record<string, number> = { sent: 1, delivered: 2, read: 3 };
export type DeliveryStatus = 'sent' | 'delivered' | 'read' | 'failed';

/** One of Meta's delivery reports ("statuses" of a webhook delivery) */
export interface StatusReport { id?: unknown; status?: unknown; timestamp?: unknown; errors?: { code?: number; title?: string; message?: string; error_data?: { details?: string } }[] }

/** Meta's reason a message did not reach the supplier ("… (code 131026)") */
export const describeFailure = (errors: StatusReport['errors'] = []): string => {
  const e = (Array.isArray(errors) ? errors[0] : null) || {};
  const text = e.error_data?.details || e.message || e.title || 'Message not delivered';
  return (e.code ? `${text} (code ${e.code})` : text).slice(0, 1000);
};

/** When the report says it happened (Meta's seconds), else now */
export const reportedAt = (r: StatusReport, now = new Date()): Date => {
  const seconds = Number(r.timestamp);
  return Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : now;
};

export interface DeliveryPatch { status?: 'failed'; deliveryStatus: DeliveryStatus; deliveredAt?: Date; readAt?: Date; lastError?: string }

/**
 * What a delivery report changes on a message (null: nothing: not a step, a step back, the same step again, or the
 * message already failed). Failed: the message's status becomes failed with Meta's reason
 */
export const deliveryPatch = (row: { status: string; deliveryStatus: string | null; deliveredAt: Date | null }, report: StatusReport, now = new Date()): DeliveryPatch | null => {
  const next = typeof report.status === 'string' ? report.status : '';
  const at = reportedAt(report, now);
  if (row.status === 'failed' || row.deliveryStatus === 'failed') return null;
  if (next === 'failed') return { status: 'failed', deliveryStatus: 'failed', lastError: describeFailure(report.errors) };
  const step = DELIVERY_ORDER[next];
  if (!step || step <= (DELIVERY_ORDER[row.deliveryStatus ?? ''] ?? 0)) return null;
  const patch: DeliveryPatch = { deliveryStatus: next as DeliveryStatus };
  if (next === 'delivered') patch.deliveredAt = at;
  if (next === 'read') {
    patch.readAt = at;
    if (!row.deliveredAt) patch.deliveredAt = at;
  }
  return patch;
};

/** One message a supplier sent to our number ("messages" of a webhook delivery) */
export interface IncomingMessage { id?: unknown; from?: unknown; type?: unknown; text?: { body?: unknown }; button?: { text?: unknown } }

/** What the supplier wrote: its text, a button's text, or its kind in brackets ("[image]") */
export const incomingText = (m: IncomingMessage): string => {
  const said = typeof m.text?.body === 'string' && m.text.body ? m.text.body : typeof m.button?.text === 'string' && m.button.text ? m.button.text : typeof m.type === 'string' && m.type ? `[${m.type}]` : '';
  return said.slice(0, 4000);
};

/** Every delivery report and message in one webhook delivery, with the senders' WhatsApp names */
export const webhookItems = (payload: unknown) => {
  const entries = (payload as { entry?: { changes?: { value?: { statuses?: StatusReport[]; messages?: IncomingMessage[]; contacts?: { profile?: { name?: string }; wa_id?: string }[] } }[] }[] } | null)?.entry;
  const changes = (Array.isArray(entries) ? entries : []).flatMap((e) => (Array.isArray(e?.changes) ? e.changes : []));
  const statuses: StatusReport[] = [];
  const messages: { message: IncomingMessage; name: string | null }[] = [];
  for (const change of changes) {
    const value = change?.value ?? {};
    for (const s of Array.isArray(value.statuses) ? value.statuses : []) statuses.push(s);
    const contacts = Array.isArray(value.contacts) ? value.contacts : [];
    for (const m of Array.isArray(value.messages) ? value.messages : []) {
      const contact = contacts.find((c) => c?.wa_id === m?.from) ?? contacts[0];
      const name = typeof contact?.profile?.name === 'string' && contact.profile.name.trim() ? contact.profile.name.trim().slice(0, 200) : null;
      messages.push({ message: m, name });
    }
  }
  return { statuses, messages };
};
