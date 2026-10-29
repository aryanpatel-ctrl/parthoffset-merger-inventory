const mongoose = require('mongoose');
const { PurchaseOrder } = require('../models');
const ApiError = require('../../../core/utils/ApiError');
const logger = require('../../../core/utils/logger');
const mailer = require('../../../core/utils/mailer');
const poLinks = require('./poLink.service');
const { buildPoPdf } = require('./poPdf.service');
const templates = require('./poEmail.templates');
const { emailBlocker } = require('./rfqCommunication.service');
const messaging = require('./whatsappMessaging.service');
const waTemplates = require('./whatsappTemplates');
const whatsapp = require('../../../core/utils/whatsapp');
const { supplierOf } = require('./partySnapshot');
const outbox = require('../../../core/utils/outbox');
const { isTemporary, isLastTry } = require('./sendQueue');

/**
 * Purchase Order communication with the supplier: email (with PDF), resend, supplier link, cancellation notice.
 * Tracking fields and the communication log are written with direct collection updates (bookkeeping,
 * kept out of the change history).
 */

const SUPPLIER_FIELDS = 'supplierName email concernPersonEmail concernPersonName gstNo officeAddress whatsappNumber whatsappConsent';
const WA_REACHED = ['sent', 'delivered', 'read'];
const supplierEmail = (supplier) => (supplier?.email || supplier?.concernPersonEmail || '').trim();
const oid = (id) => new mongoose.Types.ObjectId(String(id));
/** The supplier's name as the PO has it (its own copy, point-in-time rule 2026-10-24) */
const nameOf = (po) => supplierOf(po).name || 'Supplier';
/**
 * Where a notice about a PO the supplier already has goes: the address the PO itself was emailed to (stored on the
 * PO), only when there is none the master's current one
 */
const sentAddressOf = (po) => String(po.emailTo || '').trim() || supplierEmail(po.supplier);

/** PO with everything the email / PDF / page need */
const loadPoFull = async (id) => {
  const po = await PurchaseOrder.findOne({ _id: id, status: { $ne: 2 } })
    .populate('supplier', SUPPLIER_FIELDS)
    .populate('materialRequisition', 'requisitionNo')
    .populate('materialRequisitions', 'requisitionNo')
    .populate('linkedRfq', 'rfqNumber')
    .populate({ path: 'sourceQuote', select: 'quoteNumber vendorRFQ', populate: { path: 'vendorRFQ', select: 'rfqNumber' } })
    .populate('source.rfq', 'rfqNumber')
    .populate('createdBy', 'name email')
    .lean();
  if (!po) throw ApiError.notFound('Purchase Order not found');
  return po;
};

const logPo = async (poId, entries = [], extraSet = {}) => {
  const update = {};
  if (entries.length) update.$push = { communicationLog: { $each: entries.map((e) => ({ at: new Date(), ...e })) } };
  if (Object.keys(extraSet).length) update.$set = extraSet;
  if (!Object.keys(update).length) return;
  await PurchaseOrder.collection.updateOne({ _id: oid(poId) }, update);
};

const buyerOf = (po) => (po.createdBy && typeof po.createdBy === 'object' ? po.createdBy : null);
const replyTo = (po) => process.env.RFQ_REPLY_TO || buyerOf(po)?.email || undefined;

/** Can this PO be emailed? Returns a reason when not */
const emailProblem = (po) => emailBlocker() || (!supplierEmail(po.supplier) ? `${supplierOf(po).name || 'The supplier'} has no email address in the supplier master.` : null);

/**
 * Email the PO (PDF attached, link to view and confirm). Never throws for delivery problems.
 * @param {Object} options - { userId, resend, note, cc } cc: addresses copied besides the supplier (from the send popup);
 *   when not given, the ones of the last send are used again (Email PO again, Send again unchanged)
 */
const sendOrderEmail = async (poId, { userId, resend = false, note, cc } = {}) => {
  const po = await loadPoFull(poId);
  const to = supplierEmail(po.supplier);
  const copies = [...new Set((Array.isArray(cc) ? cc : po.emailCc || []).map((a) => String(a || '').trim().toLowerCase()).filter(Boolean))]
    .filter((a) => a !== String(to || '').toLowerCase());
  const supplierName = nameOf(po);
  // Signed with the name this version was first emailed with ("Email PO again" signs the same way after the buyer's
  // name changes in the user master); a new version (or the first email) is signed by the buyer as now
  const buyer = buyerOf(po);
  const signer = resend && po.sentByName ? po.sentByName : buyer?.name || po.sentByName || '';
  const { url } = await poLinks.getOrCreateLink({ poId: po._id, supplierId: po.supplier?._id || po.supplier, userId });
  let pdf;
  try {
    pdf = await buildPoPdf(po);
  } catch (error) {
    logger.error('PO PDF failed', { poNumber: po.poNumber, error: error.message });
  }
  const previous = po.revision > 0 ? (po.revisions || [])[po.revisions.length - 1] : null;
  const message = templates.poOrder({ po, supplierName, url, buyer: buyer || signer ? { ...(buyer || {}), name: signer || undefined } : null, resend, note, previousTotal: previous?.totalAmount });
  const sent = await mailer.sendMail({
    to,
    subject: message.subject,
    html: message.html,
    text: message.text,
    replyTo: replyTo(po),
    cc: copies.length ? copies.join(', ') : undefined,
    attachments: pdf ? [{ filename: `${po.poNumber}${po.revision ? `-R${po.revision}` : ''}.pdf`, content: pdf, contentType: 'application/pdf' }] : [],
  });
  const now = new Date();
  await logPo(
    po._id,
    [{
      type: sent.success ? 'email_sent' : 'email_failed',
      by: userId || undefined,
      detail: sent.success
        ? `${po.revision && !resend ? `Revision ${po.revision} emailed` : resend ? 'PO emailed again' : 'PO emailed'} to ${to}${copies.length ? ` (cc: ${copies.join(', ')})` : ''}${pdf ? ' with PDF' : ''}${note ? ` · note: ${note}` : ''}`
        : `Email to ${to} failed: ${sent.error}`,
    }],
    sent.success
      ? { emailTo: to, emailCc: copies, emailStatus: 'sent', emailError: null, emailSentAt: now, ...(signer ? { sentByName: signer } : {}) }
      : { emailTo: to, emailCc: copies, emailStatus: 'failed', emailError: sent.error }
  );
  if (sent.success) await PurchaseOrder.collection.updateOne({ _id: po._id }, { $inc: { emailCount: 1 } });
  return { success: sent.success, error: sent.error, email: to, cc: copies, url };
};

/** Resend the PO email (still with the supplier); cc: the new CC list (omitted: the same CC as last time) */
const resendOrderEmail = async (poId, userId, { cc } = {}) => {
  const po = await loadPoFull(poId);
  if (po.hold?.active) throw ApiError.badRequest(`${po.poNumber} is on hold. Resume it before sending it again.`);
  if (!['sent_to_vendor', 'acknowledged'].includes(po.poStatus)) {
    throw ApiError.badRequest('The PO can be emailed again only while it is with the supplier');
  }
  const problem = emailProblem(po);
  if (problem) throw ApiError.badRequest(problem);
  const result = await sendOrderEmail(po._id, { userId, resend: po.emailStatus === 'sent', ...(Array.isArray(cc) ? { cc } : {}) });
  if (!result.success) throw ApiError.badRequest(`Email failed: ${result.error}`);
  return result;
};

/** Link for sharing by WhatsApp / copy */
const getSupplierLink = async (poId, userId) => {
  const po = await loadPoFull(poId);
  // A finished order (cancelled, fully received, closed short) has nothing left to confirm or deliver: its link was
  // revoked (P-12) and is never handed out again
  if (['cancelled', 'received', 'closed'].includes(po.poStatus)) {
    throw ApiError.badRequest(`${po.poNumber || 'This PO'} is ${String(po.poStatus).replace(/_/g, ' ')}: the order is finished; the supplier link is closed.`);
  }
  if (!['sent_to_vendor', 'acknowledged', 'supplier_rejected', 'partially_received'].includes(po.poStatus)) {
    throw ApiError.badRequest('Send the PO to the supplier first');
  }
  const { url } = await poLinks.getOrCreateLink({ poId: po._id, supplierId: po.supplier?._id || po.supplier, userId });
  return { url, supplierName: supplierOf(po).name, phone: po.contactPhone || '' };
};

// ------------------------------------------------------------------ WhatsApp

/** Why this PO cannot go out on WhatsApp, or null */
const whatsappProblem = async (po) => {
  const wa = await messaging.status();
  if (!wa.configured) return wa.blocker || 'WhatsApp is not set up on the server yet.';
  if (wa.limitReached) return `This month's WhatsApp limit (${wa.monthlyLimit} messages) is reached.`;
  const ready = messaging.supplierReadiness(po.supplier);
  if (!ready.ok) return `${supplierOf(po).name || 'The supplier'}: ${ready.reason}. Update it in Master → Supplier.`;
  return null;
};

/**
 * Send the PO on WhatsApp: PDF attached, button to the confirm page. A revised PO uses the "revised"
 * template (old total and the reason). Never throws for delivery problems.
 * @param {Object} options - { userId, note, resend }
 */
const sendOrderWhatsApp = async (poId, { userId, note } = {}) => {
  const po = await loadPoFull(poId);
  const supplierName = nameOf(po);
  const { url } = await poLinks.getOrCreateLink({ poId: po._id, supplierId: po.supplier?._id || po.supplier, userId });
  const fileName = `${po.poNumber}${po.revision ? `-R${po.revision}` : ''}.pdf`;
  const revised = po.revision > 0;
  const previous = revised ? (po.revisions || [])[po.revisions.length - 1] : null;
  const message = revised
    ? waTemplates.poRevised({ po, supplierName, url, previousTotal: previous?.totalAmount, note })
    : waTemplates.poOrder({ po, supplierName, url, note });

  let outcome;
  let pdf = null;
  try {
    pdf = await buildPoPdf(po);
  } catch (error) {
    logger.error('PO PDF failed', { poNumber: po.poNumber, error: error.message });
  }
  const upload = pdf ? await whatsapp.uploadMedia(pdf, { fileName }) : { success: false, error: 'The PO PDF could not be made' };
  if (!upload.success) {
    outcome = { success: false, number: whatsapp.normalizePhone(po.supplier?.whatsappNumber), error: `PDF upload failed: ${upload.error}` };
  } else {
    outcome = await messaging.send({
      docType: 'po', docId: po._id, supplier: po.supplier, purpose: revised ? 'revised' : 'order', message, userId,
      document: { mediaId: upload.mediaId, fileName },
    });
  }

  const shown = whatsapp.formatPhone(outcome.number);
  const now = new Date();
  await logPo(
    po._id,
    [{
      type: outcome.success ? 'whatsapp_sent' : 'whatsapp_failed',
      by: userId || undefined,
      detail: outcome.success
        ? `${revised ? `Revision ${po.revision}` : 'PO'} sent on WhatsApp to ${shown} with PDF${note ? ` · note: ${note}` : ''}`
        : `WhatsApp to ${shown || 'the supplier'} not sent: ${outcome.error}`,
    }],
    outcome.success
      ? { waTo: outcome.number, waStatus: 'sent', waMessageId: outcome.messageId, waSentAt: now, waError: null, waDeliveredAt: null, waReadAt: null }
      : { waTo: outcome.number || null, waStatus: 'failed', waError: outcome.error }
  );
  if (outcome.success) await PurchaseOrder.collection.updateOne({ _id: po._id }, { $inc: { waCount: 1 } });
  return { success: !!outcome.success, error: outcome.error, number: outcome.number, messageId: outcome.messageId, url };
};

/**
 * Queue the PO for its supplier (owner request 2026-10-28: the Send button waited for the PDF, the WhatsApp upload
 * and the email one after another, ~6 s). The chosen channels are marked "sending" and one queue event sends them in
 * the background, at the same time (outbox.afterCommit after the caller's transaction). Inside that transaction
 * (session): queued only if the send itself commits.
 * @param {{ sendVia: 'email'|'whatsapp'|'both', cc?: string[] }} opts
 */
const queueOrder = async (poId, userId, { sendVia, cc } = {}, session = null) => {
  const set = {};
  if (sendVia === 'email' || sendVia === 'both') Object.assign(set, { emailStatus: 'sending', emailError: null });
  if (sendVia === 'whatsapp' || sendVia === 'both') Object.assign(set, { waStatus: 'sending', waError: null });
  if (!Object.keys(set).length) return null;
  await PurchaseOrder.collection.updateOne({ _id: new mongoose.Types.ObjectId(String(poId)) }, { $set: set }, session ? { session } : {});
  require('./outboxHandlers'); // the handler is registered before the event can run
  return outbox.enqueue('po.sendOrder', { poId: String(poId), userId: userId ? String(userId) : null, sendVia, ...(Array.isArray(cc) ? { cc } : {}) }, { session, createdBy: userId || null });
};

// ------------------------------------------------------------------ a PO stopped before its queued messages went out

/**
 * Why a queued PO message may not go out any more, or null (review finding 2026-10-29: a PO cancelled or put on hold
 * while its email waited for a retry was still emailed, PDF and a new supplier link included)
 */
const stopReasonOf = (po) => {
  if (po.poStatus === 'cancelled') return 'the PO was cancelled before it went out';
  if (po.hold?.active) return 'the PO was put on hold before it went out (send it again after resuming it)';
  return null;
};

const QUEUED_CHANNELS = [
  { name: 'email', status: 'emailStatus', error: 'emailError', log: 'email_failed', label: 'PO email' },
  { name: 'whatsapp', status: 'waStatus', error: 'waError', log: 'whatsapp_failed', label: 'PO WhatsApp' },
];

/**
 * The PO's channels still "sending" (queued, nothing went out on them yet) that must not go out any more: marked
 * "not sent" with the reason and noted in the PO's history, so a queue retry never sends them and no cancellation /
 * hold notice is due for them. Conditional on "sending": a channel the queue finished in the meantime keeps "sent"
 * (its notice is then due). `where`: only while the PO is still so (e.g. still on hold).
 * @returns the channels stopped ('email' / 'whatsapp')
 */
const stopQueuedChannels = async (poId, reason, userId, where = {}) => {
  const stopped = [];
  for (const c of QUEUED_CHANNELS) { // eslint-disable-line no-restricted-syntax
    // eslint-disable-next-line no-await-in-loop
    const r = await PurchaseOrder.collection.updateOne({ _id: oid(poId), ...where, [c.status]: 'sending' }, { $set: { [c.status]: 'not_sent', [c.error]: `Not sent: ${reason}` } });
    if (r.modifiedCount) stopped.push(c);
  }
  if (stopped.length) {
    await logPo(poId, stopped.map((c) => ({ type: c.log, by: userId || undefined, detail: `${c.label} not sent: ${reason}` })));
    logger.info('Queued PO messages not sent', { poId: String(poId), reason, channels: stopped.map((c) => c.name) });
  }
  return stopped.map((c) => c.name);
};

/**
 * Cancelled / put on hold while its messages were on their way: the notice may have run in the meantime and found
 * the channel still "sending" (nothing to tell then), so the notice is queued again for what went out just now. The
 * cancellation remembers what it sent (never twice); the hold notice goes only on these channels.
 */
const noticeAfterLateSend = async (poId, sent, userId) => {
  if (!sent.length) return;
  const now = await PurchaseOrder.findById(poId).select('poStatus hold.active cancellationReason').lean();
  let event = null;
  if (now?.poStatus === 'cancelled') {
    event = await outbox.enqueue('po.cancellationEmail', { poId: String(poId), reason: now.cancellationReason || '', userId }, { createdBy: userId || null });
  } else if (now?.hold?.active) {
    event = await outbox.enqueue('po.holdNotice', { poId: String(poId), kind: 'held', userId, only: sent }, { createdBy: userId || null });
  }
  if (event) {
    logger.info('PO stopped while its messages went out: notice queued again', { poId: String(poId), type: event.type, channels: sent });
    if (outbox.inBackground()) outbox.kick();
  }
};

/**
 * The queued PO messages (outbox handler 'po.sendOrder'): the channels still marked "sending", at the same time.
 * Safe to run again (a channel already sent is no longer "sending"). WhatsApp alone that did not go out: the email
 * instead. A temporary failure is marked "sending" again and the event retried; on the last try it stays "failed"
 * (the PO page offers Email PO again / Send on WhatsApp again). A PO cancelled or put on hold in the meantime sends
 * nothing (its channels are marked not sent).
 */
const sendQueuedOrder = async ({ poId, userId, sendVia, cc }, event = null) => {
  const lastTry = isLastTry(event);
  const po = await loadPoFull(poId);
  const stop = stopReasonOf(po);
  if (stop) return { email: null, whatsapp: null, fallback: false, stopped: await stopQueuedChannels(po._id, stop, userId) };
  const viaEmail = po.emailStatus === 'sending';
  const viaWhatsApp = po.waStatus === 'sending';
  try {
    let email = null;
    let whatsapp = null;
    if (viaEmail && viaWhatsApp) {
      // The supplier's link first, so both messages use the same one
      await poLinks.getOrCreateLink({ poId: po._id, supplierId: po.supplier?._id || po.supplier, userId });
      [whatsapp, email] = await Promise.all([sendOrderWhatsApp(po._id, { userId }), sendOrderEmail(po._id, { userId, cc })]);
    } else if (viaWhatsApp) {
      whatsapp = await sendOrderWhatsApp(po._id, { userId });
    } else if (viaEmail) {
      email = await sendOrderEmail(po._id, { userId, cc });
    }
    const waRetry = !lastTry && whatsapp && !whatsapp.success && isTemporary(whatsapp.error);
    const fallback = sendVia === 'whatsapp' && whatsapp && !whatsapp.success && !waRetry && !emailProblem(await loadPoFull(po._id));
    if (fallback) email = await sendOrderEmail(po._id, { userId, cc });
    await noticeAfterLateSend(po._id, [email?.success ? 'email' : null, whatsapp?.success ? 'whatsapp' : null].filter(Boolean), userId);
    if (!lastTry) {
      const set = {};
      if (waRetry) set.waStatus = 'sending';
      if (email && !email.success && isTemporary(email.error)) set.emailStatus = 'sending';
      if (Object.keys(set).length) {
        await PurchaseOrder.collection.updateOne({ _id: po._id }, { $set: set });
        throw new Error(`Will try again: ${[waRetry ? `WhatsApp (${whatsapp.error})` : null, set.emailStatus ? `email (${email.error})` : null].filter(Boolean).join('; ')}`);
      }
    }
    logger.info('Purchase Order messages sent', { poNumber: po.poNumber, emailed: email?.success, whatsapped: whatsapp?.success });
    return { email, whatsapp, fallback: !!(fallback && email?.success) };
  } catch (error) {
    // Out of tries: nothing stays "sending" for ever
    if (lastTry) {
      const fresh = await PurchaseOrder.findById(po._id).select('emailStatus waStatus').lean();
      const set = {};
      if (fresh?.emailStatus === 'sending') Object.assign(set, { emailStatus: 'failed', emailError: error.message });
      if (fresh?.waStatus === 'sending') Object.assign(set, { waStatus: 'failed', waError: error.message });
      if (Object.keys(set).length) await PurchaseOrder.collection.updateOne({ _id: po._id }, { $set: set });
    }
    throw error;
  }
};

/** Send the PO on WhatsApp again (still with the supplier) */
const resendOrderWhatsApp = async (poId, userId) => {
  const po = await loadPoFull(poId);
  if (po.hold?.active) throw ApiError.badRequest(`${po.poNumber} is on hold. Resume it before sending it again.`);
  if (!['sent_to_vendor', 'acknowledged'].includes(po.poStatus)) {
    throw ApiError.badRequest('The PO can be sent again only while it is with the supplier');
  }
  const problem = await whatsappProblem(po);
  if (problem) throw ApiError.badRequest(problem);
  const result = await sendOrderWhatsApp(po._id, { userId });
  if (!result.success) throw ApiError.badRequest(`WhatsApp failed: ${result.error}`);
  return result;
};

/** Delivery report for the PO's WhatsApp message (webhook): status, log, email instead when it failed */
const onWhatsAppStatus = async (record) => {
  const po = await loadPoFull(record.docId).catch(() => null);
  if (!po) return;
  const set = {};
  if (po.waMessageId === record.messageId) {
    set.waStatus = record.status;
    if (record.deliveredAt) set.waDeliveredAt = record.deliveredAt;
    if (record.readAt) set.waReadAt = record.readAt;
    if (record.status === 'failed') set.waError = record.error;
  }
  const logs = [];
  if (record.status === 'read') logs.push({ type: 'whatsapp_read', byName: supplierOf(po).name, detail: `${record.purpose === 'cancelled' ? 'Cancellation' : 'PO'} read on WhatsApp` });
  if (record.status === 'failed') logs.push({ type: 'whatsapp_failed', detail: `WhatsApp not delivered: ${record.error}` });
  await logPo(po._id, logs, set);

  // A WhatsApp-only PO that could not be delivered: email it instead (once)
  if (record.status === 'failed' && ['order', 'revised'].includes(record.purpose) && po.emailStatus !== 'sent'
      && ['sent_to_vendor', 'acknowledged'].includes(po.poStatus) && !emailProblem(po)) {
    const claim = await mongoose.model('WhatsAppMessage').updateOne({ _id: record._id, fallbackEmailed: false }, { $set: { fallbackEmailed: true } });
    if (claim.modifiedCount) await sendOrderEmail(po._id, {});
  }
};

/** The supplier answered on WhatsApp: PO Activity + email to the buyer */
const onWhatsAppReply = async (record, { text, name }) => {
  const po = await loadPoFull(record.docId).catch(() => null);
  if (!po) return;
  await logPo(po._id, [{ type: 'whatsapp_reply', byName: `${name} (${supplierOf(po).name || 'supplier'})`, detail: text }]);
  messaging.alertBuyer(
    buyerOf(po)?.email,
    `${nameOf(po)} replied on WhatsApp about ${po.poNumber}`,
    `${supplierOf(po).name || 'The supplier'} (${name}) wrote on WhatsApp about ${po.poNumber}:\n\n"${text}"\n\nAnswer from the WhatsApp Business app or by phone; the ERP does not send free-form replies.`
  );
};

/** A WhatsApp message of this purpose for the PO that went out (or is going out) since `since` */
const whatsappSentFor = (po, purpose, since = null) => mongoose.model('WhatsAppMessage').exists({
  docType: 'po', docId: po._id, purpose, status: { $ne: 'failed' }, ...(since ? { createdAt: { $gte: new Date(since) } } : {}),
});

/**
 * Tell the supplier a PO it received is cancelled, the way it received it: on WhatsApp when it got the order there,
 * by email when it was emailed. Safe to run again (the outbox retries it): each channel's cancellation goes out once
 * (review finding 2026-10-29: every retry for a failed email sent the WhatsApp cancellation again). A channel whose
 * PO message was still queued ("sending") got nothing, so no cancellation is due on it: it is marked not sent first,
 * so the queue never sends the PO after all.
 * @returns {{ sent: number, failed: string[], temporary: boolean }} temporary: a channel failed for a reason worth
 *   another try (the outbox handler retries only then; what went out is not sent again)
 */
const sendCancellationEmail = async (poId, reason, userId) => {
  await stopQueuedChannels(poId, stopReasonOf({ poStatus: 'cancelled' }), userId, { poStatus: 'cancelled' });
  const po = await loadPoFull(poId);
  const out = { sent: 0, failed: [], temporary: false };
  const failed = (channel, error, retryable = true) => {
    out.failed.push(`${channel}: ${error}`);
    if (retryable && isTemporary(error)) out.temporary = true;
  };
  // On WhatsApp when the PO reached the supplier there
  if (WA_REACHED.includes(po.waStatus) && !(await whatsappSentFor(po, 'cancelled')) && !(await whatsappProblem(po))) {
    const message = waTemplates.poCancelled({ po, supplierName: nameOf(po), reason });
    const sent = await messaging.send({ docType: 'po', docId: po._id, supplier: po.supplier, purpose: 'cancelled', message, userId });
    await logPo(po._id, [{
      type: sent.success ? 'whatsapp_sent' : 'whatsapp_failed',
      by: userId || undefined,
      detail: sent.success ? `Cancellation sent on WhatsApp to ${whatsapp.formatPhone(sent.number)}` : `WhatsApp cancellation not sent: ${sent.error}`,
    }]);
    if (sent.success) out.sent += 1; else failed('WhatsApp', sent.error, !sent.skipped);
  }
  // By email when it was emailed (the PO's history says whether the cancellation was emailed already)
  const emailed = (po.communicationLog || []).some((e) => e.type === 'cancel_email_sent');
  if (po.emailStatus === 'sent' && !emailed && !emailBlocker()) {
    const to = sentAddressOf(po);
    const message = templates.poCancelled({ po, supplierName: nameOf(po), reason, buyer: buyerOf(po) });
    const sent = await mailer.sendMail({ to, subject: message.subject, html: message.html, text: message.text, replyTo: replyTo(po) });
    await logPo(po._id, [{
      type: sent.success ? 'cancel_email_sent' : 'cancel_email_failed',
      by: userId || undefined,
      detail: sent.success ? `Cancellation emailed to ${to}` : `Cancellation email to ${to} failed: ${sent.error}`,
    }]);
    if (sent.success) out.sent += 1; else failed('Email', sent.error);
  }
  return out;
};

/**
 * Tell the supplier a PO it has is on hold / still on hold (reminder) / resumed, the way the PO reached it: on
 * WhatsApp when it got the order there, by email when it was emailed (both when both). A PO that was handed over
 * by hand gets nothing (the buyer tells the supplier). The reason for the hold is internal and not sent.
 * While on hold, a PO message still queued ("sending") got nothing, so no notice is due on that channel: it is marked
 * not sent first, so the queue never sends the order while it is held (review finding 2026-10-29).
 * @param {'held'|'reminder'|'resumed'} kind
 * @param {{ only?: string[] }} options - only these channels ('email' / 'whatsapp'): a notice queued again after a
 *   late send (noticeAfterLateSend)
 * @returns {{ sent: number, failed: string[], temporary: boolean }}
 */
const sendHoldNotice = async (poId, kind, userId, { only = null } = {}) => {
  if (kind !== 'resumed') {
    await stopQueuedChannels(poId, stopReasonOf({ hold: { active: true } }), userId, { 'hold.active': true, poStatus: { $ne: 'cancelled' } });
  }
  const po = await loadPoFull(poId);
  // Nothing to say any more: resumed before a held / reminder notice went out, or held again before "resumed"; and
  // never about an order that is finished (received / closed / cancelled: the cancellation has its own message)
  if ((kind === 'resumed') === !!po.hold?.active) return { sent: 0, failed: [], temporary: false, skipped: true };
  if (['received', 'closed', 'cancelled'].includes(po.poStatus)) return { sent: 0, failed: [], temporary: false, skipped: true };
  const supplierName = nameOf(po);
  const label = { held: 'On-hold notice', reminder: 'On-hold reminder', resumed: 'Resume notice' }[kind];
  const on = (channel) => !only || only.includes(channel);
  // "On hold" goes once per channel and hold (a notice queued again after a late send skips a channel already told)
  const since = kind === 'held' ? po.hold?.at : null;
  const toldByEmail = !!since && (po.communicationLog || []).some((e) => e.type === 'hold_notice_sent' && new Date(e.at) >= new Date(since) && String(e.detail || '').startsWith(`${label} emailed`));
  const out = { sent: 0, failed: [], temporary: false };
  const failed = (channel, error, retryable = true) => {
    out.failed.push(`${channel}: ${error}`);
    if (retryable && isTemporary(error)) out.temporary = true;
  };
  const log = [];
  if (on('whatsapp') && WA_REACHED.includes(po.waStatus) && !(since && await whatsappSentFor(po, 'hold_held', since)) && !(await whatsappProblem(po))) {
    const message = waTemplates.poHoldNotice({ po, supplierName, kind, since: po.hold?.at });
    const sent = await messaging.send({ docType: 'po', docId: po._id, supplier: po.supplier, purpose: `hold_${kind}`, message, userId });
    if (sent.success) out.sent += 1; else failed('WhatsApp', sent.error, !sent.skipped);
    log.push({ type: sent.success ? 'hold_notice_sent' : 'hold_notice_failed', by: userId || undefined, detail: sent.success ? `${label} sent on WhatsApp to ${whatsapp.formatPhone(sent.number)}` : `${label} not sent on WhatsApp: ${sent.error}` });
  }
  if (on('email') && po.emailStatus === 'sent' && !toldByEmail && !emailBlocker()) {
    const to = sentAddressOf(po);
    const message = templates.poHoldNotice({ po, supplierName, kind, since: po.hold?.at, buyer: buyerOf(po) });
    const sent = await mailer.sendMail({ to, subject: message.subject, html: message.html, text: message.text, replyTo: replyTo(po) });
    if (sent.success) out.sent += 1; else failed('Email', sent.error);
    log.push({ type: sent.success ? 'hold_notice_sent' : 'hold_notice_failed', by: userId || undefined, detail: sent.success ? `${label} emailed to ${to}` : `${label} email to ${to} failed: ${sent.error}` });
  }
  if (log.length) await logPo(po._id, log);
  return out;
};

/**
 * Remind the supplier about goods still due on a PO (the buyer's "Remind supplier", user decision 2026-10-24), the
 * way the PO reached it: WhatsApp when it got the order there, email when it was emailed (both when both). A PO that
 * was handed over by hand gets a note in its history (the buyer phones the supplier). Never on hold or finished.
 * @returns {{ sent: number, failed: string[], noted: boolean, daysLate: number }}
 */
const sendDeliveryReminder = async (poId, userId, { note } = {}) => {
  const po = await loadPoFull(poId);
  if (po.hold?.active) throw ApiError.badRequest(`${po.poNumber} is on hold: resume it before reminding the supplier.`);
  if (!PurchaseOrder.WITH_SUPPLIER.includes(po.poStatus)) throw ApiError.badRequest(`${po.poNumber || 'The PO'} is not with the supplier, so there is nothing to remind.`);
  const plain = po.toObject ? po.toObject() : po;
  const late = PurchaseOrder.overdueOf(plain);
  const pending = (plain.items || []).map((l) => ({ itemName: l.itemName, unit: l.unit, qty: Math.max(0, (l.quantity || 0) - (l.receivedQty || 0) - (l.shortClosedQty || 0)) })).filter((l) => l.qty > 0);
  if (!pending.length) throw ApiError.badRequest(`Everything on ${po.poNumber} is in: nothing to remind.`);
  const supplierName = nameOf(po);
  const dueDate = late?.dueDate || po.expectedDeliveryDate;
  const text = String(note || '').trim();
  const out = { sent: 0, failed: [], noted: false, daysLate: late?.daysLate || 0 };
  const log = [];
  if (WA_REACHED.includes(po.waStatus) && !(await whatsappProblem(po))) {
    const message = waTemplates.poDeliveryReminder({ po, supplierName, dueDate });
    const sent = await messaging.send({ docType: 'po', docId: po._id, supplier: po.supplier, purpose: 'delivery_reminder', message, userId });
    if (sent.success) out.sent += 1; else out.failed.push(`WhatsApp: ${sent.error}`);
    log.push({ type: sent.success ? 'delivery_reminder_sent' : 'delivery_reminder_failed', by: userId || undefined, detail: sent.success ? `Delivery reminder sent on WhatsApp to ${whatsapp.formatPhone(sent.number)}` : `Delivery reminder not sent on WhatsApp: ${sent.error}` });
  }
  if (po.emailStatus === 'sent' && !emailBlocker()) {
    const to = sentAddressOf(po);
    const copies = (po.emailCc || []).filter((a) => a && a !== String(to || '').toLowerCase());
    const message = templates.poDeliveryReminder({ po, supplierName, dueDate, daysLate: late?.daysLate, pending, note: text, buyer: buyerOf(po) });
    const sent = await mailer.sendMail({ to, cc: copies.length ? copies.join(', ') : undefined, subject: message.subject, html: message.html, text: message.text, replyTo: replyTo(po) });
    if (sent.success) out.sent += 1; else out.failed.push(`Email: ${sent.error}`);
    log.push({ type: sent.success ? 'delivery_reminder_sent' : 'delivery_reminder_failed', by: userId || undefined, detail: sent.success ? `Delivery reminder emailed to ${to}${copies.length ? ` (cc: ${copies.join(', ')})` : ''}` : `Delivery reminder email to ${to} failed: ${sent.error}` });
  }
  if (!log.length) {
    // Handed over by hand (or no channel works): the buyer reminds the supplier themselves; the history keeps it
    out.noted = true;
    log.push({ type: 'delivery_reminder_noted', by: userId || undefined, detail: `Supplier reminded about the delivery (by phone / in person)${text ? `: ${text}` : ''}` });
  } else if (text) {
    log[log.length - 1].detail += ` · note: ${text}`;
  }
  await logPo(po._id, log);
  return out;
};

module.exports = {
  loadPoFull,
  logPo,
  emailProblem,
  whatsappProblem,
  sendOrderEmail,
  sendOrderWhatsApp,
  queueOrder,
  sendQueuedOrder,
  resendOrderEmail,
  resendOrderWhatsApp,
  onWhatsAppStatus,
  onWhatsAppReply,
  getSupplierLink,
  sendCancellationEmail,
  sendHoldNotice,
  sendDeliveryReminder,
  supplierEmail,
};
