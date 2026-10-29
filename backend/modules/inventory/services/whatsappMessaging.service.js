const mongoose = require('mongoose');
const { WhatsAppMessage } = require('../models');
const whatsapp = require('../../../core/utils/whatsapp');
const mailer = require('../../../core/utils/mailer');
const logger = require('../../../utils/logger');

/**
 * Sending WhatsApp messages to suppliers and following their delivery.
 *
 * A supplier gets WhatsApp only when: WhatsApp is set up, the supplier has a valid WhatsApp number, the
 * supplier agreed to WhatsApp messages, and this month's limit (WHATSAPP_MONTHLY_LIMIT) is not reached.
 * Every message is stored (WhatsAppMessage) and updated from Meta's delivery reports (webhook).
 */

const ORDER = { sending: 0, sent: 1, delivered: 2, read: 3 };

/** Start of the current month in India */
const monthStart = (now = new Date()) => {
  const [y, m] = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).split('-');
  return new Date(`${y}-${m}-01T00:00:00+05:30`);
};

/** WhatsApp messages sent this month (failed ones that never left do not count) */
const usageThisMonth = () => WhatsAppMessage.countDocuments({ createdAt: { $gte: monthStart() }, messageId: { $type: 'string' } });

const usage = async () => {
  const limit = whatsapp.monthlyLimit();
  const sent = await usageThisMonth();
  return { sentThisMonth: sent, monthlyLimit: limit, limitReached: limit > 0 && sent >= limit };
};

/**
 * Can this supplier be sent a WhatsApp message? (does not check the monthly limit)
 * @returns {{ ok: boolean, number: string, reason?: string }}
 */
const supplierReadiness = (supplier) => {
  const blocker = whatsapp.whatsappBlocker();
  if (blocker) return { ok: false, number: '', reason: whatsapp.isWhatsAppEnabled() ? 'WhatsApp is not set up on the server' : 'WhatsApp is turned off for now' };
  const number = whatsapp.normalizePhone(supplier?.whatsappNumber);
  if (!number) return { ok: false, number: '', reason: 'No WhatsApp number in the supplier master' };
  if (!supplier?.whatsappConsent?.given) return { ok: false, number, reason: 'The supplier has not agreed to WhatsApp messages' };
  return { ok: true, number };
};

/** Server-wide status for the screens (send dialogs, panels) */
const status = async () => {
  const blocker = whatsapp.whatsappBlocker() || (!process.env.PUBLIC_APP_URL ? 'The public address for supplier links (PUBLIC_APP_URL) is not set.' : null);
  return {
    // false: switched off on purpose (WHATSAPP_ENABLED=false); the screens say "temporarily unavailable"
    enabled: whatsapp.isWhatsAppEnabled(),
    configured: !blocker,
    blocker,
    ...(await usage()),
  };
};

/**
 * Send one template message and keep a record of it.
 * @param {Object} args - { docType, docId, supplierEntry?, supplier, purpose, message: { template, bodyParams, buttonParam }, document?, userId }
 * @returns {Promise<{ success, number, messageId?, error?, skipped?: boolean, recordId? }>}
 */
const send = async ({ docType, docId, supplierEntry, supplier, purpose, message, document, userId }) => {
  const ready = supplierReadiness(supplier);
  if (!ready.ok) return { success: false, skipped: true, number: ready.number, error: ready.reason };
  const { limitReached, monthlyLimit } = await usage();
  if (limitReached) {
    return { success: false, skipped: true, number: ready.number, error: `This month's WhatsApp limit (${monthlyLimit} messages) is reached` };
  }

  const record = await WhatsAppMessage.create({
    to: ready.number,
    supplier: supplier?._id,
    template: message.template,
    docType,
    docId,
    supplierEntry,
    purpose,
    status: 'sending',
    createdBy: userId || undefined,
  });
  const result = await whatsapp.sendTemplate({ to: ready.number, ...message, document });
  if (result.success) {
    await WhatsAppMessage.updateOne({ _id: record._id }, { $set: { messageId: result.messageId, status: 'sent', sentAt: new Date() } });
  } else {
    await WhatsAppMessage.updateOne({ _id: record._id }, { $set: { status: 'failed', failedAt: new Date(), error: result.error, errorCode: result.code } });
  }
  return { ...result, number: ready.number, recordId: String(record._id) };
};

// ------------------------------------------------------------------ delivery reports (webhook)

const describeFailure = (errors = []) => {
  const e = errors[0] || {};
  const text = e.error_data?.details || e.message || e.title || 'Message not delivered';
  return { error: e.code ? `${text} (code ${e.code})` : text, code: e.code };
};

/** One status from Meta: sent / delivered / read / failed */
const applyStatus = async (event) => {
  const record = await WhatsAppMessage.findOne({ messageId: event.id });
  if (!record) return null; // not one of ours (e.g. a test message sent from Meta's screen)
  const at = event.timestamp ? new Date(Number(event.timestamp) * 1000) : new Date();
  const next = event.status;
  const set = {};
  if (next === 'failed') {
    if (record.status === 'failed') return null;
    Object.assign(set, { status: 'failed', failedAt: at, ...describeFailure(event.errors) });
    set.errorCode = set.code;
    delete set.code;
  } else if (ORDER[next] !== undefined) {
    // Reports can arrive out of order: never go back (read stays read)
    if (record.status === 'failed' || ORDER[next] <= ORDER[record.status]) return null;
    set.status = next;
    if (next === 'delivered') set.deliveredAt = at;
    if (next === 'read') { set.readAt = at; if (!record.deliveredAt) set.deliveredAt = at; }
  } else {
    return null;
  }
  // Conditional: two reports for the same message processed at once cannot both win
  const updated = await WhatsAppMessage.findOneAndUpdate({ _id: record._id, status: record.status }, { $set: set }, { new: true });
  if (!updated) return null;

  // Tell the document (RFQ supplier line or PO) about it
  try {
    if (updated.docType === 'rfq') await require('./rfqCommunication.service').onWhatsAppStatus(updated);
    if (updated.docType === 'po') await require('./poCommunication.service').onWhatsAppStatus(updated);
  } catch (error) {
    logger.error('WhatsApp status could not be applied', { messageId: event.id, error: error.message });
  }
  return updated;
};

/** A supplier wrote to the business number: alert the buyer of the latest RFQ / PO sent to that number */
const applyIncoming = async (message, contacts = []) => {
  const from = whatsapp.normalizePhone(message.from);
  if (!from) return null;
  const last = await WhatsAppMessage.findOne({ to: from }).sort({ createdAt: -1 }).lean();
  const text = message.text?.body || message.button?.text || (message.type ? `[${message.type}]` : '');
  const name = contacts[0]?.profile?.name || from;
  if (!last) {
    logger.info('WhatsApp message from an unknown number', { from });
    return null;
  }
  try {
    if (last.docType === 'rfq') await require('./rfqCommunication.service').onWhatsAppReply(last, { text, name });
    if (last.docType === 'po') await require('./poCommunication.service').onWhatsAppReply(last, { text, name });
  } catch (error) {
    logger.error('WhatsApp reply could not be recorded', { from, error: error.message });
  }
  return last;
};

/** Everything in one webhook delivery from Meta */
const handleWebhook = async (payload) => {
  const changes = (payload?.entry || []).flatMap((e) => e.changes || []);
  for (const change of changes) {
    const value = change.value || {};
    for (const event of value.statuses || []) {
      // eslint-disable-next-line no-await-in-loop
      await applyStatus(event);
    }
    for (const message of value.messages || []) {
      // eslint-disable-next-line no-await-in-loop
      await applyIncoming(message, value.contacts);
    }
  }
};

/** Short alert email to the buyer (fire and forget) */
const alertBuyer = (to, subject, text) => {
  const address = process.env.BUYER_ALERT_TO || to;
  if (!address || !mailer.isEmailConfigured()) return;
  mailer.sendMail({ to: address, subject, text, html: `<p>${String(text).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c])).replace(/\n/g, '<br>')}</p>` }).catch(() => {});
};

module.exports = {
  monthStart,
  usage,
  status,
  supplierReadiness,
  send,
  applyStatus,
  applyIncoming,
  handleWebhook,
  alertBuyer,
  ORDER,
  oid: (id) => new mongoose.Types.ObjectId(String(id)),
};
