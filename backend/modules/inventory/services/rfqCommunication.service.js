const mongoose = require('mongoose');
const { VendorRFQ } = require('../models');
const ApiError = require('../../../core/utils/ApiError');
const { RFQ_STATUS } = require('../../../core/config/constants');
const mailer = require('../../../core/utils/mailer');
const vendorLinks = require('./vendorLink.service');
const templates = require('./rfqEmail.templates');
const waTemplates = require('./whatsappTemplates');
const messaging = require('./whatsappMessaging.service');
const whatsapp = require('../../../core/utils/whatsapp');
const logger = require('../../../utils/logger');
const outbox = require('../../../core/utils/outbox');
const { isTemporary, inParallel, isLastTry } = require('./sendQueue');

/**
 * Supplier communication for an RFQ: emailing the RFQ, reminders, deadline changes and quotation links.
 *
 * Tracking fields on each supplier entry (email status, reminders) and the communication log are written
 * with direct collection updates: they are bookkeeping, not edits of the RFQ, so they stay out of the
 * RFQ's change history and never conflict with a user saving the RFQ at the same moment.
 */

// RFQ statuses in which suppliers can still respond
const OPEN_STATUSES = [RFQ_STATUS.SENT, RFQ_STATUS.PARTIALLY_RECEIVED, RFQ_STATUS.ALL_RECEIVED];
// A manual reminder to the same supplier is refused within this time (double clicks, impatient retries)
const MANUAL_REMINDER_GAP_MS = 10 * 60 * 1000;
// Automatic reminder: once, in the last 24 hours before the deadline, to suppliers emailed 12+ hours earlier
const AUTO_REMINDER_WINDOW_MS = 24 * 60 * 60 * 1000;
const AUTO_REMINDER_MIN_AGE_MS = 12 * 60 * 60 * 1000;

const supplierEmail = (supplier) => (supplier?.email || supplier?.concernPersonEmail || '').trim();
const oid = (id) => new mongoose.Types.ObjectId(String(id));
// Registered by the master module; looked up when used so load order does not matter
const Supplier = () => mongoose.model('Supplier');
const isWithdrawn = (entry) => entry.responseStatus === 'withdrawn';

/** What the server can do right now (shown on the RFQ / PO screens before sending) */
const getEmailStatus = async () => {
  const publicUrl = vendorLinks.getPublicBaseUrl();
  const wa = await messaging.status();
  return {
    emailConfigured: mailer.isEmailConfigured(),
    fromEmail: mailer.isEmailConfigured() ? mailer.getMailFrom() : null,
    publicUrlConfigured: Boolean(publicUrl),
    publicUrl,
    canEmail: mailer.isEmailConfigured() && Boolean(publicUrl),
    whatsapp: wa,
    canWhatsApp: wa.configured && !wa.limitReached,
  };
};

/** Reason WhatsApp cannot be used right now, or null */
const whatsappProblem = async () => {
  const wa = await messaging.status();
  if (!wa.configured) return wa.blocker || 'WhatsApp is not set up on the server yet.';
  if (wa.limitReached) return `This month's WhatsApp limit (${wa.monthlyLimit} messages) is reached. Send by email, or raise WHATSAPP_MONTHLY_LIMIT.`;
  return null;
};

/** 'email' | 'whatsapp' | 'both' | 'manual' -> channels */
const channelsFor = (sendVia) => ({
  email: sendVia === 'email' || sendVia === 'both',
  whatsapp: sendVia === 'whatsapp' || sendVia === 'both',
});

const WA_REACHED = ['sent', 'delivered', 'read'];
/** Follow-ups (reminders, deadline, withdrawal) go where the supplier was reached before */
const channelsOfEntry = (entry) => ({
  email: entry.emailStatus === 'sent' || ['email', 'both'].includes(entry.sentVia),
  whatsapp: WA_REACHED.includes(entry.waStatus),
});

/** Check the chosen way of sending can work at all (before anything changes) */
const assertCanSend = async (sendVia) => {
  const ch = channelsFor(sendVia);
  if (ch.email) {
    const blocker = emailBlocker();
    if (blocker) throw ApiError.badRequest(blocker);
  }
  if (ch.whatsapp) {
    const problem = await whatsappProblem();
    if (problem) throw ApiError.badRequest(problem);
    if (!vendorLinks.getPublicBaseUrl()) throw ApiError.badRequest('The public address for supplier links (PUBLIC_APP_URL) is not set.');
  }
};

/** Reason emailing is not possible, or null */
const emailBlocker = () => {
  if (!mailer.isEmailConfigured()) {
    return 'Email is not set up on the server yet (SMTP settings are missing). Send the RFQ as "I will send it myself" and share the quotation links instead.';
  }
  if (!vendorLinks.getPublicBaseUrl()) {
    return 'The public address for supplier links (PUBLIC_APP_URL) is not set, so suppliers could not open their quotation page.';
  }
  return null;
};

const loadRfq = async (rfqId) => {
  const rfq = await VendorRFQ.findOne({ _id: rfqId, status: { $ne: 2 } })
    .populate('suppliers.supplier', 'supplierName email concernPersonEmail concernPersonName whatsappNumber whatsappConsent')
    .populate('createdBy', 'name email')
    .lean();
  if (!rfq) throw ApiError.notFound('Vendor RFQ not found');
  return rfq;
};

const findEntry = (rfq, entryId) => {
  const entry = (rfq.suppliers || []).find((s) => String(s._id) === String(entryId));
  if (!entry) throw ApiError.notFound('Supplier is not part of this RFQ');
  return entry;
};

/** Append communication log entries (and optional entry field updates) without touching anything else */
const logCommunication = async (rfqId, logs = [], session = null) => {
  if (!logs.length) return;
  await VendorRFQ.collection.updateOne(
    { _id: new mongoose.Types.ObjectId(String(rfqId)) },
    { $push: { communicationLog: { $each: logs.map((l) => ({ at: new Date(), automatic: false, ...l })) } } },
    session ? { session } : {}
  );
};

const updateEntry = async (rfqId, entryId, set = {}, inc = {}) => {
  const update = {};
  Object.entries(set).forEach(([k, v]) => {
    update.$set = update.$set || {};
    update.$set[`suppliers.$.${k}`] = v;
  });
  Object.entries(inc).forEach(([k, v]) => {
    update.$inc = update.$inc || {};
    update.$inc[`suppliers.$.${k}`] = v;
  });
  if (!Object.keys(update).length) return;
  await VendorRFQ.collection.updateOne(
    {
      _id: new mongoose.Types.ObjectId(String(rfqId)),
      'suppliers._id': new mongoose.Types.ObjectId(String(entryId)),
    },
    update
  );
};

// supplier: the supplier as the RFQ went to it (the entry's copy), for the VENDOR box of the letterhead
const buildEmail = (kind, { rfq, supplierName, url, reason, extra = {}, supplier }) => {
  const buyer = rfq.createdBy && typeof rfq.createdBy === 'object' ? rfq.createdBy : null;
  if (kind === 'reminder') return templates.rfqReminder({ rfq, supplierName, url, buyer, supplier });
  if (kind === 'deadline') return templates.rfqDeadlineChanged({ rfq, supplierName, url, buyer, reason, supplier });
  if (kind === 'extension') return templates.rfqExtensionRequest({ rfq, supplierName, url, buyer, reason, supplier, ...extra });
  if (kind === 'reopen') return templates.rfqRevisionReopened({ rfq, supplierName, url, buyer, reason, supplier, ...extra });
  return templates.rfqInvitation({ rfq, supplierName, url, buyer, supplier });
};
const EMAIL_SENT_LABEL = { deadline: 'New deadline sent', reminder: 'Reminder sent', extension: 'Extension request sent', reopen: 'Reopened for revision, link sent' };

/**
 * Email one supplier entry. Never throws for delivery problems; returns the outcome.
 * @param {'invitation'|'reminder'|'deadline'} kind
 */
const emailEntry = async (rfq, entry, kind, { userId, automatic = false, reason, keepSentVia = false, extra } = {}) => {
  const supplier = entry.supplier || {};
  const supplierName = supplier.supplierName || 'Supplier';
  const to = supplierEmail(supplier);
  const result = { entryId: String(entry._id), supplierName, email: to || null, kind };

  if (!to) {
    if (kind === 'invitation') await updateEntry(rfq._id, entry._id, { emailStatus: 'no_email', emailError: 'No email address in the supplier master' });
    return { ...result, success: false, error: 'No email address in the supplier master' };
  }

  const { url } = await vendorLinks.getOrCreateLink({
    rfqId: rfq._id,
    supplierEntryId: entry._id,
    supplierId: supplier._id || entry.supplier,
    userId,
  });
  const message = buildEmail(kind, { rfq, supplierName, url, reason, extra, supplier: entry.supplierSnapshot || supplier });
  // Supplier replies go to the buyer, or to RFQ_REPLY_TO when set (e.g. a shared purchase inbox)
  const buyerEmail = process.env.RFQ_REPLY_TO || rfq.createdBy?.email;
  const sent = await mailer.sendMail({ to, subject: message.subject, html: message.html, text: message.text, replyTo: buyerEmail });
  const now = new Date();

  if (kind === 'reminder') {
    if (sent.success) await updateEntry(rfq._id, entry._id, { lastReminderAt: now, email: to }, { reminderCount: 1 });
  } else if (kind === 'invitation') {
    await updateEntry(
      rfq._id,
      entry._id,
      sent.success
        ? { emailStatus: 'sent', emailError: null, emailSentAt: now, email: to, ...(keepSentVia ? {} : { sentVia: 'email' }) }
        : { emailStatus: 'failed', emailError: sent.error, email: to },
      sent.success ? { emailCount: 1 } : {}
    );
  }

  const logType = kind === 'reminder'
    ? (sent.success ? 'reminder_sent' : 'reminder_failed')
    : (sent.success ? 'email_sent' : 'email_failed');
  await logCommunication(rfq._id, [{
    type: kind === 'deadline' && sent.success ? 'email_sent' : logType,
    supplier: supplier._id || entry.supplier,
    supplierName,
    by: userId || undefined,
    automatic,
    detail: sent.success
      ? `${EMAIL_SENT_LABEL[kind] || 'RFQ emailed'} to ${to}`
      : `Email to ${to} failed: ${sent.error}`,
  }]);

  return { ...result, success: sent.success, error: sent.success ? undefined : sent.error };
};

const WA_BUILDERS = {
  invitation: waTemplates.rfqRequest,
  reminder: waTemplates.rfqReminder,
  deadline: waTemplates.rfqDeadline,
  withdrawn: waTemplates.rfqWithdrawn,
};
const WA_LABEL = { invitation: 'RFQ', reminder: 'Reminder', deadline: 'New deadline', withdrawn: 'Withdrawal notice' };

/**
 * WhatsApp one supplier entry (approved template, private link button). Never throws for delivery problems.
 * @param {'invitation'|'reminder'|'deadline'|'withdrawn'} kind
 */
const whatsappEntry = async (rfq, entry, kind, { userId, automatic = false, reason, keepSentVia = false } = {}) => {
  const supplier = entry.supplier || {};
  const supplierName = supplier.supplierName || 'Supplier';
  const result = { entryId: String(entry._id), supplierName, kind, channel: 'whatsapp' };
  const { url } = await vendorLinks.getOrCreateLink({ rfqId: rfq._id, supplierEntryId: entry._id, supplierId: supplier._id || entry.supplier, userId });
  const message = WA_BUILDERS[kind]({ rfq, supplierName, url, reason });
  const sent = await messaging.send({
    docType: 'rfq', docId: rfq._id, supplierEntry: entry._id, supplier, purpose: kind, message, userId,
  });
  const now = new Date();
  const shown = whatsapp.formatPhone(sent.number);

  if (sent.success) {
    await updateEntry(rfq._id, entry._id, {
      waStatus: 'sent', waMessageId: sent.messageId, waNumber: sent.number, waSentAt: now, waError: null,
      ...(kind === 'invitation' && !keepSentVia && !['email', 'both'].includes(entry.sentVia) ? { sentVia: 'whatsapp' } : {}),
      ...(kind === 'reminder' ? { lastReminderAt: now } : {}),
    }, { waCount: 1, ...(kind === 'reminder' ? { reminderCount: 1 } : {}) });
  } else if (kind === 'invitation') {
    await updateEntry(rfq._id, entry._id, { waStatus: sent.skipped ? 'no_whatsapp' : 'failed', waError: sent.error, waNumber: sent.number || null });
  }
  await logCommunication(rfq._id, [{
    type: sent.success ? 'whatsapp_sent' : 'whatsapp_failed',
    supplier: supplier._id || entry.supplier,
    supplierName,
    by: userId || undefined,
    automatic,
    detail: sent.success ? `${WA_LABEL[kind]} sent on WhatsApp to ${shown}` : `WhatsApp ${WA_LABEL[kind].toLowerCase()} not sent${shown ? ` to ${shown}` : ''}: ${sent.error}`,
  }]);
  return { ...result, success: !!sent.success, skipped: !!sent.skipped, number: sent.number, error: sent.success ? undefined : sent.error };
};

/**
 * Send to one supplier on the chosen channels. When WhatsApp alone was chosen and is not possible for this
 * supplier (no number, no consent, limit, error), the email goes instead.
 */
const dispatch = async (rfq, entry, kind, channels, opts = {}) => {
  // Sent on both (a queued retry may send only the channel that still has to go: opts.sendVia says what was chosen)
  const both = opts.sendVia ? opts.sendVia === 'both' : channels.email && channels.whatsapp;
  let wa = null;
  let email = null;
  if (channels.email && channels.whatsapp) {
    // At the same time (each takes ~2 s at Gmail / Meta); the supplier's link first, so both use the same one
    await vendorLinks.getOrCreateLink({ rfqId: rfq._id, supplierEntryId: entry._id, supplierId: entry.supplier?._id || entry.supplier, userId: opts.userId });
    [wa, email] = await Promise.all([
      whatsappEntry(rfq, entry, kind, { ...opts, keepSentVia: both }),
      emailEntry(rfq, entry, kind, { ...opts, keepSentVia: both }),
    ]);
  } else if (channels.whatsapp) {
    wa = await whatsappEntry(rfq, entry, kind, { ...opts, keepSentVia: both });
  }
  // WhatsApp alone that did not go out: the email instead (not while a temporary failure is still being retried)
  const fallback = channels.whatsapp && !channels.email && !wa.success && opts.fallbackEmail !== false
    && !(opts.retryTemporary && !wa.skipped && isTemporary(wa.error));
  if ((channels.email && !channels.whatsapp) || fallback) {
    email = await emailEntry(rfq, entry, kind, { ...opts, keepSentVia: both || fallback });
  }
  const supplierName = entry.supplier?.supplierName || 'Supplier';
  const errors = [wa && !wa.success ? `WhatsApp: ${wa.error}` : null, email && !email.success ? `Email: ${email.error}` : null].filter(Boolean);
  return {
    entryId: String(entry._id),
    supplierName,
    kind,
    success: !!(wa?.success || email?.success),
    whatsapp: wa,
    email: email?.email || null,
    emailResult: email,
    emailed: !!email?.success,
    whatsapped: !!wa?.success,
    fallback: fallback && !!email?.success,
    error: errors.length ? errors.join(' · ') : undefined,
  };
};

const assertOpen = (rfq, action) => {
  if (!OPEN_STATUSES.includes(rfq.rfqStatus)) {
    throw ApiError.badRequest(`${action} is only possible while the RFQ is waiting for quotations`);
  }
};

const summarise = (results) => ({
  results,
  sent: results.filter((r) => r.success).length,
  failed: results.filter((r) => !r.success).length,
  whatsapped: results.filter((r) => r.whatsapped).length,
  emailed: results.filter((r) => r.emailed || (r.channel !== 'whatsapp' && r.whatsapped === undefined && r.success)).length,
  fallbacks: results.filter((r) => r.fallback).length,
});

/**
 * Queue the RFQ for these suppliers (owner request 2026-10-28: the Send button waited ~2-4 s per message, one after
 * another). Each entry is marked "sending" on its channels and one queue event sends them all in the background, at
 * the same time (outbox.afterCommit after the caller's transaction). Inside that transaction (session): the messages
 * are queued only if the send itself commits.
 * @returns the queue event (null when there is nobody to send to)
 */
const queueInvitations = async (rfqId, userId, sendVia, entryIds = [], session = null) => {
  const ids = entryIds.map((id) => new mongoose.Types.ObjectId(String(id)));
  const channels = channelsFor(sendVia);
  if (!ids.length || !(channels.email || channels.whatsapp)) return null;
  const set = {};
  if (channels.email) Object.assign(set, { 'suppliers.$[e].emailStatus': 'sending', 'suppliers.$[e].emailError': null });
  if (channels.whatsapp) Object.assign(set, { 'suppliers.$[e].waStatus': 'sending', 'suppliers.$[e].waError': null });
  await VendorRFQ.collection.updateOne(
    { _id: new mongoose.Types.ObjectId(String(rfqId)) },
    { $set: set },
    { arrayFilters: [{ 'e._id': { $in: ids } }], ...(session ? { session } : {}) }
  );
  require('./outboxHandlers'); // the handler is registered before the event can run
  return outbox.enqueue('rfq.sendInvitations', { rfqId: String(rfqId), userId: userId ? String(userId) : null, sendVia, entryIds: ids.map(String) }, { session, createdBy: userId || null });
};

const QUEUED_CHANNELS = [
  { status: 'emailStatus', error: 'emailError', log: 'email_failed', label: 'RFQ email' },
  { status: 'waStatus', error: 'waError', log: 'whatsapp_failed', label: 'RFQ WhatsApp' },
];

/**
 * Suppliers' channels still "sending" (queued, nothing went out on them yet) that must not go out any more: marked
 * "not sent" with the reason and noted in the RFQ's history, so a queue retry never sends them (review finding
 * 2026-10-29). Conditional on "sending": a channel sent in the meantime keeps its status.
 */
const stopQueuedEntries = async (rfq, entries, reason, userId) => {
  const logs = [];
  for (const entry of entries) { // eslint-disable-line no-restricted-syntax
    for (const c of QUEUED_CHANNELS) { // eslint-disable-line no-restricted-syntax
      if (entry[c.status] !== 'sending') continue; // eslint-disable-line no-continue
      // eslint-disable-next-line no-await-in-loop
      const r = await VendorRFQ.collection.updateOne(
        { _id: oid(rfq._id), suppliers: { $elemMatch: { _id: oid(entry._id), [c.status]: 'sending' } } },
        { $set: { [`suppliers.$.${c.status}`]: 'not_sent', [`suppliers.$.${c.error}`]: `Not sent: ${reason}` } }
      );
      if (r.modifiedCount) {
        logs.push({ type: c.log, supplier: entry.supplier?._id || entry.supplier, supplierName: entry.supplier?.supplierName || 'Supplier', by: userId || undefined, detail: `${c.label} not sent: ${reason}` });
      }
    }
  }
  if (logs.length) {
    await logCommunication(rfq._id, logs);
    logger.info('Queued RFQ messages not sent', { rfqNumber: rfq.rfqNumber, reason, count: logs.length });
  }
  return logs.length;
};

/**
 * The queued RFQ messages (outbox handler 'rfq.sendInvitations'): every supplier still marked "sending", several at
 * once. Safe to run again: a channel already sent is no longer "sending". A temporary failure is marked "sending"
 * again and the event retried; on the last try it stays "failed" (the RFQ page offers Send again). Nothing goes out
 * once the RFQ is no longer open (e.g. cancelled while a message waited for a retry), nor to a supplier withdrawn in
 * the meantime: those channels are marked not sent.
 */
const sendQueuedInvitations = async ({ rfqId, userId, sendVia, entryIds = [] }, event = null) => {
  const lastTry = isLastTry(event);
  const rfq = await loadRfq(rfqId);
  const channels = channelsFor(sendVia);
  const wanted = new Set(entryIds.map(String));
  const queued = rfq.suppliers.filter((e) => wanted.has(String(e._id)) && (e.emailStatus === 'sending' || e.waStatus === 'sending'));
  if (!OPEN_STATUSES.includes(rfq.rfqStatus)) {
    const why = rfq.rfqStatus === RFQ_STATUS.CANCELLED ? 'cancelled' : 'no longer open for quotations';
    return { ...summarise([]), stopped: await stopQueuedEntries(rfq, queued, `the RFQ was ${why} before it went out`, userId) };
  }
  await stopQueuedEntries(rfq, queued.filter(isWithdrawn), 'the supplier was withdrawn from the RFQ before it went out', userId);
  const targets = queued.filter((e) => !isWithdrawn(e));
  try {
    const results = await inParallel(targets, 4, (entry) => dispatch(rfq, entry, 'invitation', {
      email: channels.email && entry.emailStatus === 'sending',
      whatsapp: channels.whatsapp && entry.waStatus === 'sending',
    }, { userId, sendVia, fallbackEmail: sendVia === 'whatsapp', retryTemporary: !lastTry }));
    if (!lastTry) {
      const again = [];
      for (const r of results) { // eslint-disable-line no-restricted-syntax
        const set = {};
        if (r.whatsapp && !r.whatsapp.success && !r.whatsapp.skipped && isTemporary(r.whatsapp.error)) set.waStatus = 'sending';
        if (r.emailResult && !r.emailResult.success && isTemporary(r.emailResult.error)) set.emailStatus = 'sending';
        if (Object.keys(set).length) {
          // eslint-disable-next-line no-await-in-loop
          await updateEntry(rfq._id, r.entryId, set);
          again.push(`${r.supplierName} (${r.error})`);
        }
      }
      if (again.length) throw new Error(`Will try again: ${again.join('; ')}`);
    }
    return summarise(results);
  } catch (error) {
    // Out of tries: nothing stays "sending" for ever
    if (lastTry) {
      const fresh = await loadRfq(rfqId);
      for (const e of fresh.suppliers.filter((x) => wanted.has(String(x._id)))) { // eslint-disable-line no-restricted-syntax
        const set = {};
        if (e.emailStatus === 'sending') Object.assign(set, { emailStatus: 'failed', emailError: error.message });
        if (e.waStatus === 'sending') Object.assign(set, { waStatus: 'failed', waError: error.message });
        // eslint-disable-next-line no-await-in-loop
        if (Object.keys(set).length) await updateEntry(rfqId, e._id, set);
      }
    }
    throw error;
  }
};

/** Send the RFQ on WhatsApp to one supplier (e.g. the number was added later, or the first attempt failed) */
const sendWhatsAppInvitation = async (rfqId, entryId, userId) => {
  const problem = await whatsappProblem();
  if (problem) throw ApiError.badRequest(problem);
  const rfq = await loadRfq(rfqId);
  assertOpen(rfq, 'Sending the RFQ on WhatsApp');
  const entry = findEntry(rfq, entryId);
  if (isWithdrawn(entry)) throw ApiError.badRequest('This supplier was withdrawn from the RFQ. Add the supplier again to send the RFQ.');
  if (entry.responseStatus === 'quoted') throw ApiError.badRequest('This supplier has already quoted');
  if (new Date(rfq.validUntil) < new Date()) throw ApiError.badRequest('The response deadline has passed. Extend the deadline first.');
  const ready = messaging.supplierReadiness(entry.supplier);
  if (!ready.ok) throw ApiError.badRequest(`${entry.supplier?.supplierName || 'This supplier'}: ${ready.reason}. Update it in Master → Supplier.`);
  const result = await whatsappEntry(rfq, entry, 'invitation', { userId, keepSentVia: entry.emailStatus === 'sent' });
  if (!result.success) throw ApiError.badRequest(result.error);
  if (entry.emailStatus === 'sent') await updateEntry(rfq._id, entry._id, { sentVia: 'both' });
  return result;
};

/** Email the RFQ again to one supplier (after a failure, or when its address changed in the master) */
const resendInvitation = async (rfqId, entryId, userId) => {
  const blocker = emailBlocker();
  if (blocker) throw ApiError.badRequest(blocker);
  const rfq = await loadRfq(rfqId);
  assertOpen(rfq, 'Sending the RFQ email');
  const entry = findEntry(rfq, entryId);
  if (isWithdrawn(entry)) throw ApiError.badRequest('This supplier was withdrawn from the RFQ. Add the supplier again to send the RFQ.');
  if (entry.responseStatus === 'quoted') throw ApiError.badRequest('This supplier has already quoted');
  if (new Date(rfq.validUntil) < new Date()) throw ApiError.badRequest('The response deadline has passed. Extend the deadline first.');
  const result = await emailEntry(rfq, entry, 'invitation', { userId });
  if (!result.success) throw ApiError.badRequest(result.error);
  return result;
};

/**
 * Remind suppliers that have not responded.
 * @param {String[]} entryIds - specific suppliers; all pending ones when empty
 */
const sendReminders = async (rfqId, userId, entryIds = [], { automatic = false } = {}) => {
  const blocker = emailBlocker();
  const waProblem = await whatsappProblem();
  if (blocker && waProblem) throw ApiError.badRequest(blocker);
  const rfq = await loadRfq(rfqId);
  assertOpen(rfq, 'Sending reminders');
  // In Quotation Review the suppliers' links take no quotation: nobody is asked to quote
  if (rfq.quotationReviewLock) await require('./quotationReview.service').assertQuotesUnlocked(rfq._id);
  if (new Date(rfq.validUntil) < new Date()) throw ApiError.badRequest('The response deadline has passed. Extend the deadline first.');

  const now = Date.now();
  const wanted = entryIds.length ? entryIds.map(String) : null;
  const targets = rfq.suppliers.filter((s) => (!wanted || wanted.includes(String(s._id))) && s.responseStatus === 'pending' && !s.quoteReceived);
  if (!targets.length) throw ApiError.badRequest('Every selected supplier has already responded');

  const results = [];
  for (const entry of targets) {
    if (!automatic && entry.lastReminderAt && now - new Date(entry.lastReminderAt).getTime() < MANUAL_REMINDER_GAP_MS) {
      results.push({ entryId: String(entry._id), supplierName: entry.supplier?.supplierName, success: false, error: 'A reminder was sent a few minutes ago' });
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    results.push(await remindEntry(rfq, entry, { userId, automatic, emailOk: !blocker, whatsappOk: !waProblem }));
  }
  return summarise(results);
};

/**
 * Remind one supplier where it was reached: WhatsApp reminder if the RFQ went out on WhatsApp, email
 * reminder if it was emailed. A supplier never reached at all gets the full RFQ email (as before).
 */
const remindEntry = async (rfq, entry, { userId, automatic = false, emailOk = true, whatsappOk = true }) => {
  const ch = channelsOfEntry(entry);
  const wa = ch.whatsapp && whatsappOk ? await whatsappEntry(rfq, entry, 'reminder', { userId, automatic }) : null;
  const needEmail = emailOk && (ch.email || !ch.whatsapp || (wa && !wa.success));
  // A supplier that never received the first email gets the full RFQ email instead
  const email = needEmail ? await emailEntry(rfq, entry, entry.emailStatus === 'sent' ? 'reminder' : 'invitation', { userId, automatic, keepSentVia: true }) : null;
  return {
    entryId: String(entry._id),
    supplierName: entry.supplier?.supplierName,
    success: !!(wa?.success || email?.success),
    whatsapped: !!wa?.success,
    emailed: !!email?.success,
    error: [wa && !wa.success ? `WhatsApp: ${wa.error}` : null, email && !email.success ? `Email: ${email.error}` : null].filter(Boolean).join(' · ') || (!wa && !email ? 'Nothing to send on' : undefined),
  };
};

/**
 * A link revoked by the RFQ's own life (P-12) stays dead: copying / replacing it must not hand out a new working
 * link once the RFQ is cancelled, its purchase orders are made, the supplier has a PO from it (its link was closed
 * then) or the supplier's PO was cancelled / closed short (the open quantity goes to another supplier, never back)
 */
const assertLinkMayOpen = (rfq, entry) => {
  const n = rfq.rfqNumber;
  const name = entry.supplier?.supplierName || 'This supplier';
  if (rfq.rfqStatus === RFQ_STATUS.CANCELLED) throw ApiError.badRequest(`${n} is cancelled: its quotation links no longer work and no new link is made.`);
  if (rfq.rfqStatus === RFQ_STATUS.PO_GENERATED) throw ApiError.badRequest(`Purchase orders were already made from ${n}: its quotation links are closed. Share the purchase order's own link with the supplier instead.`);
  const supplierId = String(entry.supplier?._id || entry.supplier);
  const own = (rfq.awards || []).filter((a) => String(a.supplier?._id || a.supplier) === supplierId);
  if (own.some((a) => a.purchaseOrder)) throw ApiError.badRequest(`${name} already has a purchase order from ${n}: its quotation link was closed when the PO was made. Share the purchase order's own link instead.`);
  if (own.some((a) => a.releasedFrom)) throw ApiError.badRequest(`${name}'s purchase order from ${n} was cancelled or closed short: its quotation link stays closed (the open quantity goes to another supplier).`);
};

/** The quotation link of one supplier (for sharing by WhatsApp / phone when there is no email) */
const getSupplierLink = async (rfqId, entryId, userId) => {
  const rfq = await loadRfq(rfqId);
  if (rfq.rfqStatus === RFQ_STATUS.DRAFT) throw ApiError.badRequest('Send the RFQ first; the link opens once the RFQ is sent');
  const entry = findEntry(rfq, entryId);
  if (isWithdrawn(entry)) throw ApiError.badRequest('This supplier was withdrawn from the RFQ');
  assertLinkMayOpen(rfq, entry);
  const link = await vendorLinks.getOrCreateLink({
    rfqId: rfq._id,
    supplierEntryId: entry._id,
    supplierId: entry.supplier?._id || entry.supplier,
    userId,
  });
  return {
    url: link.url,
    supplierName: entry.supplier?.supplierName,
    publicUrlConfigured: Boolean(vendorLinks.getPublicBaseUrl()),
  };
};

/** Replace a supplier's link (e.g. it was forwarded to the wrong person); the old one stops working */
const regenerateSupplierLink = async (rfqId, entryId, userId, { sendEmail = false } = {}) => {
  const rfq = await loadRfq(rfqId);
  if (rfq.rfqStatus === RFQ_STATUS.DRAFT) throw ApiError.badRequest('Send the RFQ first');
  const entry = findEntry(rfq, entryId);
  if (isWithdrawn(entry)) throw ApiError.badRequest('This supplier was withdrawn from the RFQ');
  assertLinkMayOpen(rfq, entry);
  const link = await vendorLinks.regenerateLink({
    rfqId: rfq._id,
    supplierEntryId: entry._id,
    supplierId: entry.supplier?._id || entry.supplier,
    userId,
    reason: 'Replaced by a new link',
  });
  await logCommunication(rfq._id, [{
    type: 'link_regenerated',
    supplier: entry.supplier?._id || entry.supplier,
    supplierName: entry.supplier?.supplierName,
    by: userId,
    detail: 'Quotation link replaced; the previous link no longer works',
  }]);

  let email = null;
  if (sendEmail && OPEN_STATUSES.includes(rfq.rfqStatus)) {
    const blocker = emailBlocker();
    email = blocker ? { success: false, error: blocker } : await emailEntry(rfq, entry, 'invitation', { userId });
  }
  return { url: link.url, email };
};

/** The new deadline, checked (a real date in the future) */
const parseDeadline = (validUntil) => {
  const newDeadline = new Date(validUntil);
  if (Number.isNaN(newDeadline.getTime())) throw ApiError.badRequest('Invalid deadline');
  if (newDeadline <= new Date()) throw ApiError.badRequest('The new deadline must be in the future');
  return newDeadline;
};

/**
 * Set the new deadline on a loaded RFQ document and save it (with the history entry and the log line).
 * @returns {Promise<{ previous, validUntil }>}
 */
const applyDeadline = async (rfq, userId, { validUntil, reason }, session = null) => {
  const newDeadline = parseDeadline(validUntil);
  if (![RFQ_STATUS.DRAFT, ...OPEN_STATUSES].includes(rfq.rfqStatus)) {
    throw ApiError.badRequest('The deadline can only be changed before a supplier is selected');
  }
  const previous = rfq.validUntil;
  if (previous && Math.abs(new Date(previous) - newDeadline) < 60 * 1000) {
    throw ApiError.badRequest('The new deadline is the same as the current one');
  }

  rfq.validUntil = newDeadline;
  rfq.deadlineHistory.push({ from: previous, to: newDeadline, reason: reason || undefined, by: userId, at: new Date() });
  rfq.autoReminderAt = undefined; // the automatic reminder may run again for the new deadline
  rfq.updatedBy = userId;
  await rfq.save(session ? { session } : {});

  await logCommunication(rfq._id, [{
    type: 'deadline_extended',
    by: userId,
    detail: `Deadline changed from ${templates.formatDeadline(previous)} to ${templates.formatDeadline(newDeadline)}${reason ? ` (${reason})` : ''}`,
  }], session);
  return { previous, validUntil: newDeadline };
};

/**
 * Tell the suppliers of a sent RFQ about its new deadline (where each was reached), after the change is saved.
 * @param {String[]} skipEntryIds - entries not to tell (e.g. suppliers just added, who get the RFQ itself)
 */
const notifyDeadline = async (rfqId, userId, { reason, skipEntryIds = [] } = {}) => {
  const blocker = emailBlocker();
  const waProblem = await whatsappProblem();
  if (blocker && waProblem) return { results: [], sent: 0, failed: 0, skipped: blocker };
  const fresh = await loadRfq(rfqId);
  const skip = skipEntryIds.map(String);
  const results = [];
  for (const entry of fresh.suppliers.filter((s) => !['declined', 'withdrawn'].includes(s.responseStatus) && !skip.includes(String(s._id)))) {
    const ch = channelsOfEntry(entry);
    // eslint-disable-next-line no-await-in-loop
    const wa = ch.whatsapp && !waProblem ? await whatsappEntry(fresh, entry, 'deadline', { userId, reason }) : null;
    // Email: where it was emailed (new deadline), or the full RFQ to a supplier not reached yet
    const needEmail = !blocker && (ch.email || !ch.whatsapp || (wa && !wa.success));
    // eslint-disable-next-line no-await-in-loop
    const email = needEmail ? await emailEntry(fresh, entry, entry.emailStatus === 'sent' ? 'deadline' : 'invitation', { userId, reason, keepSentVia: true }) : null;
    results.push({ entryId: String(entry._id), supplierName: entry.supplier?.supplierName, success: !!(wa?.success || email?.success), whatsapped: !!wa?.success, emailed: !!email?.success });
  }
  return summarise(results);
};

/**
 * Move the response deadline.
 * @param {Object} data - { validUntil, reason, notifySuppliers }
 */
const changeDeadline = async (rfqId, userId, { validUntil, reason, notifySuppliers = true }) => {
  parseDeadline(validUntil);
  // In one transaction with the Quotation Review guard: not while the RFQ is in review
  let rfq;
  let newDeadline;
  await require('../../../core/utils/withTransaction')(async (session) => {
    rfq = await VendorRFQ.findOne({ _id: rfqId, status: { $ne: 2 } }).session(session);
    if (!rfq) throw ApiError.notFound('Vendor RFQ not found');
    await require('./quotationReview.service').assertQuotesUnlocked(rfq._id, { session });
    ({ validUntil: newDeadline } = await applyDeadline(rfq, userId, { validUntil, reason }, session));
  });

  let notified = null;
  if (notifySuppliers && rfq.rfqStatus !== RFQ_STATUS.DRAFT) {
    notified = await notifyDeadline(rfq._id, userId, { reason });
  }
  return { validUntil: newDeadline, notified };
};

/**
 * Add suppliers to an RFQ that was already sent (a supplier was missed). They get the same items, quantities
 * and deadline. A supplier withdrawn earlier is asked again on its old entry (and keeps its link).
 * @param {Object} data - { supplierIds, sendVia: 'email'|'manual', validUntil?, deadlineReason?, notifyExisting? }
 */
const addSuppliers = async (rfqId, userId, { supplierIds = [], sendVia = 'email', validUntil, deadlineReason, notifyExisting = true } = {}) => {
  const ids = [...new Set(supplierIds.map(String))];
  if (!ids.length) throw ApiError.badRequest('Choose at least one supplier');

  const rfq = await loadRfq(rfqId);
  assertOpen(rfq, 'Adding a supplier');
  await require('./quotationReview.service').assertQuotesUnlocked(rfq._id);
  await assertCanSend(sendVia);

  const found = await Supplier().find({ _id: { $in: ids }, status: 1 }).select('supplierName gstNo gstRegistrationType officeAddress city state pincode email').lean();
  if (found.length !== ids.length) throw ApiError.badRequest('A chosen supplier was not found or is no longer active. Reload the page and try again.');
  // One RFQ per item type: a supplier added later must sell it too (an older mixed RFQ is not re-checked)
  const rfqItemType = require('./rfqItemType');
  const types = [...new Set((rfq.items || []).map(rfqItemType.typeOf))];
  if (types.length === 1) await rfqItemType.assertSuppliersSell(ids, types[0]);
  const names = new Map(found.map((f) => [String(f._id), f.supplierName]));
  // Each added supplier as it is when the RFQ goes to it (partySnapshot), kept on its entry
  const { supplierSnapshot } = require('./partySnapshot');
  const copies = new Map(found.map((f) => [String(f._id), supplierSnapshot(f)]));
  const already = rfq.suppliers.filter((s) => !isWithdrawn(s) && ids.includes(String(s.supplier?._id || s.supplier)));
  if (already.length) {
    const list = already.map((s) => s.supplier?.supplierName || 'A supplier').join(', ');
    throw ApiError.badRequest(`${list} ${already.length === 1 ? 'is' : 'are'} already part of this RFQ`);
  }

  // The new supplier needs time to quote: after the deadline a new one is required
  const deadlinePassed = new Date(rfq.validUntil) <= new Date();
  if (deadlinePassed && !validUntil) {
    throw ApiError.badRequest('The response deadline has passed. Set a new deadline so the new supplier has time to quote.');
  }
  // A new deadline is checked now, saved in the same transaction as the new suppliers, and announced to the
  // suppliers already asked only after that commits (a refused request changes and tells nothing)
  const moveDeadline = !!validUntil && Math.abs(new Date(validUntil) - new Date(rfq.validUntil)) >= 60 * 1000;
  if (moveDeadline) parseDeadline(validUntil);
  let deadline = null;

  const { rfqStatusFromResponses } = require('./vendorRFQ.service');
  const now = new Date();
  const via = ['email', 'whatsapp', 'both'].includes(sendVia) ? sendVia : 'manual';
  const VIA_TEXT = { email: 'RFQ emailed', whatsapp: 'RFQ sent on WhatsApp', both: 'RFQ emailed and sent on WhatsApp', manual: 'to be contacted outside the system' };
  let addedIds = [];
  let queued = null;
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const doc = await VendorRFQ.findOne({ _id: rfqId, status: { $ne: 2 } }).session(session);
      if (!doc) throw ApiError.notFound('Vendor RFQ not found');
      if (!OPEN_STATUSES.includes(doc.rfqStatus)) throw ApiError.badRequest('Adding a supplier is only possible while the RFQ is waiting for quotations');
      await require('./quotationReview.service').assertQuotesUnlocked(doc._id, { session });
      for (const id of ids) {
        const existing = doc.suppliers.find((s) => String(s.supplier) === id && !isWithdrawn(s));
        if (existing) throw ApiError.badRequest(`${names.get(id)} is already part of this RFQ`);
      }
      deadline = moveDeadline ? await applyDeadline(doc, userId, { validUntil, reason: deadlineReason }, session) : null;

      const pushes = [];
      const reactivate = [];
      const logs = [];
      for (const id of ids) {
        // Only a withdrawn entry can still be found here (an active one was refused above): it is asked again
        const existing = doc.suppliers.find((s) => String(s.supplier) === id);
        if (existing) reactivate.push(existing._id);
        else pushes.push(doc.suppliers.create({ supplier: id, sentAt: now, sentVia: via, responseStatus: 'pending', addedAfterSend: true, addedAt: now, addedBy: userId, supplierSnapshot: { ...copies.get(id), at: now } }).toObject());
        logs.push({
          type: 'supplier_added',
          supplier: oid(id),
          supplierName: names.get(id),
          by: userId,
          detail: `${existing ? 'Asked again after being withdrawn' : 'Added after the RFQ was sent'} · ${VIA_TEXT[via]}`,
        });
      }

      const merged = [
        ...doc.suppliers.map((s) => ({ ...s.toObject(), ...(reactivate.some((r) => String(r) === String(s._id)) ? { responseStatus: 'pending' } : {}) })),
        ...pushes,
      ];

      if (pushes.length) {
        await VendorRFQ.collection.updateOne({ _id: doc._id }, { $push: { suppliers: { $each: pushes } } }, { session });
      }
      if (reactivate.length) {
        await VendorRFQ.collection.updateOne(
          { _id: doc._id },
          {
            $set: {
              'suppliers.$[e].responseStatus': 'pending',
              'suppliers.$[e].sentAt': now,
              'suppliers.$[e].sentVia': via,
              'suppliers.$[e].addedAfterSend': true,
              'suppliers.$[e].addedAt': now,
              'suppliers.$[e].addedBy': oid(userId),
            },
            $unset: { 'suppliers.$[e].withdrawnAt': '', 'suppliers.$[e].withdrawnBy': '', 'suppliers.$[e].withdrawReason': '' },
          },
          { session, arrayFilters: [{ 'e._id': { $in: reactivate } }] }
        );
        // Asked again: the supplier as it is now
        for (const entryId of reactivate) {
          const entry = doc.suppliers.find((x) => String(x._id) === String(entryId));
          // eslint-disable-next-line no-await-in-loop
          await VendorRFQ.collection.updateOne({ _id: doc._id, 'suppliers._id': entryId }, { $set: { 'suppliers.$.supplierSnapshot': { ...copies.get(String(entry.supplier)), at: now } } }, { session });
        }
      }
      await VendorRFQ.collection.updateOne(
        { _id: doc._id },
        { $set: { rfqStatus: rfqStatusFromResponses(merged) }, $inc: { responseRev: 1 } },
        { session }
      );
      await logCommunication(doc._id, logs, session);
      addedIds = [...pushes.map((p) => p._id), ...reactivate].map(String);
      // The new suppliers' messages are queued with them and go out in the background
      queued = via !== 'manual' ? await queueInvitations(doc._id, userId, via, addedIds, session) : null;
    });
  } finally {
    await session.endSession();
  }

  if (deadline && notifyExisting) {
    deadline = { validUntil: deadline.validUntil, notified: await notifyDeadline(rfqId, userId, { reason: deadlineReason, skipEntryIds: addedIds }) };
  } else if (deadline) {
    deadline = { validUntil: deadline.validUntil, notified: null };
  }

  // Background (the server): started now; MESSAGES_IN_BACKGROUND=false (the tests): sent before answering
  const ran = await outbox.afterCommit(queued);
  const email = ran?.result || null;
  const sending = queued && (!ran || ran.status !== 'done') ? addedIds.length : 0;
  return { added: ids.map((id) => names.get(id)), entryIds: addedIds, email, sending, sendVia: via, deadline };
};

/**
 * Withdraw a supplier that has not responded (the RFQ went to the wrong supplier, or is no longer wanted
 * from them). Their page then says no quotation is needed; they drop out of the response count.
 * @param {Object} data - { reason?, notifySupplier? }
 */
const withdrawSupplier = async (rfqId, entryId, userId, { reason, notifySupplier = true } = {}) => {
  const { rfqStatusFromResponses } = require('./vendorRFQ.service');
  let rfq;
  let entry;
  for (let attempt = 0; ; attempt += 1) {
    // eslint-disable-next-line no-await-in-loop
    rfq = await loadRfq(rfqId);
    assertOpen(rfq, 'Withdrawing a supplier');
    // eslint-disable-next-line no-await-in-loop
    await require('./quotationReview.service').assertQuotesUnlocked(rfq._id);
    entry = findEntry(rfq, entryId);
    if (isWithdrawn(entry)) throw ApiError.badRequest('This supplier is already withdrawn');
    if (entry.quoteReceived || entry.responseStatus === 'quoted') {
      throw ApiError.badRequest('This supplier has already quoted. Their quote stays in the comparison; simply do not select it.');
    }
    if (entry.responseStatus === 'declined') throw ApiError.badRequest('This supplier has already declined, so there is nothing to withdraw');
    const others = rfq.suppliers.filter((s) => String(s._id) !== String(entry._id) && !isWithdrawn(s));
    if (!others.length) throw ApiError.badRequest('This is the only supplier on the RFQ. Add another supplier first, or cancel the RFQ.');

    const merged = rfq.suppliers.map((s) => (String(s._id) === String(entry._id) ? { ...s, responseStatus: 'withdrawn' } : s));
    // eslint-disable-next-line no-await-in-loop
    const result = await VendorRFQ.collection.updateOne(
      {
        _id: rfq._id,
        rfqStatus: rfq.rfqStatus,
        responseRev: rfq.responseRev ?? null,
        // Sent for Quotation Review at the same moment: refused on the next look (the guard above)
        quotationReviewLock: null,
        suppliers: { $elemMatch: { _id: entry._id, responseStatus: 'pending', quoteReceived: { $ne: true } } },
      },
      {
        $set: {
          rfqStatus: rfqStatusFromResponses(merged),
          'suppliers.$.responseStatus': 'withdrawn',
          'suppliers.$.withdrawnAt': new Date(),
          'suppliers.$.withdrawnBy': oid(userId),
          'suppliers.$.withdrawReason': reason || null,
        },
        $inc: { responseRev: 1 },
      }
    );
    if (result.matchedCount) break;
    // A supplier responded at the same moment: look again
    if (attempt >= 2) throw ApiError.conflict('The RFQ changed in the meantime. Reload the page and try again.');
  }

  const supplierName = entry.supplier?.supplierName || 'Supplier';
  await logCommunication(rfq._id, [{
    type: 'supplier_withdrawn',
    supplier: entry.supplier?._id || entry.supplier,
    supplierName,
    by: userId,
    detail: reason || undefined,
  }]);

  // Tell the supplier only when it actually received the RFQ by email
  let email = null;
  const to = supplierEmail(entry.supplier);
  if (notifySupplier && entry.emailStatus === 'sent' && to && !emailBlocker()) {
    const message = templates.rfqWithdrawn({ rfq, supplierName, buyer: rfq.createdBy, reason, supplier: entry.supplierSnapshot || entry.supplier });
    const sent = await mailer.sendMail({ to, subject: message.subject, html: message.html, text: message.text, replyTo: process.env.RFQ_REPLY_TO || rfq.createdBy?.email });
    await logCommunication(rfq._id, [{
      type: sent.success ? 'email_sent' : 'email_failed',
      supplier: entry.supplier?._id || entry.supplier,
      supplierName,
      by: userId,
      detail: sent.success ? `Withdrawal notice emailed to ${to}` : `Withdrawal notice to ${to} failed: ${sent.error}`,
    }]);
    email = { success: sent.success, error: sent.success ? undefined : sent.error, email: to };
  }
  // ...and on WhatsApp when the RFQ reached it there
  let whatsappNotice = null;
  if (notifySupplier && WA_REACHED.includes(entry.waStatus) && !(await whatsappProblem())) {
    whatsappNotice = await whatsappEntry(rfq, entry, 'withdrawn', { userId, reason });
  }
  return { supplierName, email, whatsapp: whatsappNotice };
};

/**
 * Automatic reminder round: RFQs whose deadline is within 24 hours get one reminder to suppliers that
 * have not responded. Safe to run from several server instances (each RFQ is claimed atomically).
 */
const runAutoReminders = async () => {
  const emailOk = !emailBlocker();
  const whatsappOk = !(await whatsappProblem());
  if (!emailOk && !whatsappOk) return { processed: 0 };
  const now = new Date();
  const candidates = await VendorRFQ.find({
    status: { $ne: 2 },
    rfqStatus: { $in: [RFQ_STATUS.SENT, RFQ_STATUS.PARTIALLY_RECEIVED] },
    validUntil: { $gt: now, $lte: new Date(now.getTime() + AUTO_REMINDER_WINDOW_MS) },
    autoReminderAt: null,
    // Not while in Quotation Review (the links take no quotation then)
    quotationReviewLock: null,
  }).select('_id').lean();

  let processed = 0;
  const oldEnough = (at) => at && now - new Date(at) >= AUTO_REMINDER_MIN_AGE_MS;
  const dueOf = (rfq) => rfq.suppliers.filter((s) =>
    s.responseStatus === 'pending' &&
    !s.quoteReceived &&
    ((s.emailStatus === 'sent' && oldEnough(s.emailSentAt)) || (WA_REACHED.includes(s.waStatus) && oldEnough(s.waSentAt))) &&
    !(s.lastReminderAt && now - new Date(s.lastReminderAt) < AUTO_REMINDER_MIN_AGE_MS)
  );
  for (const { _id } of candidates) {
    try {
      // Only an RFQ with at least one supplier due now uses up its one automatic reminder: one whose suppliers
      // were reached too recently is looked at again on a later run
      // eslint-disable-next-line no-await-in-loop
      if (!dueOf(await loadRfq(_id)).length) continue;
      // Claim the RFQ so no other run (or server) reminds the same suppliers
      // eslint-disable-next-line no-await-in-loop
      const claim = await VendorRFQ.collection.updateOne({ _id, autoReminderAt: null }, { $set: { autoReminderAt: new Date() } });
      if (!claim.modifiedCount) continue;
      // eslint-disable-next-line no-await-in-loop
      const rfq = await loadRfq(_id);
      const due = dueOf(rfq);
      for (const entry of due) {
        // eslint-disable-next-line no-await-in-loop
        await remindEntry(rfq, entry, { automatic: true, emailOk: emailOk && entry.emailStatus === 'sent', whatsappOk });
      }
      processed += 1;
    } catch (error) {
      logger.error('Automatic RFQ reminder failed', { rfqId: String(_id), error: error.message });
    }
  }
  return { processed };
};

/**
 * Delivery report for a WhatsApp message of this RFQ (called by the webhook): updates the supplier line,
 * logs failures and reads, and emails the supplier instead when a WhatsApp-only message failed.
 */
const onWhatsAppStatus = async (record) => {
  const rfq = await loadRfq(record.docId).catch(() => null);
  if (!rfq) return;
  const entry = (rfq.suppliers || []).find((s) => String(s._id) === String(record.supplierEntry));
  if (!entry) return;
  const supplierName = entry.supplier?.supplierName || 'Supplier';
  const isLatest = entry.waMessageId === record.messageId;
  if (isLatest) {
    await updateEntry(rfq._id, entry._id, {
      waStatus: record.status,
      ...(record.deliveredAt ? { waDeliveredAt: record.deliveredAt } : {}),
      ...(record.readAt ? { waReadAt: record.readAt } : {}),
      ...(record.status === 'failed' ? { waError: record.error } : {}),
    });
  }
  if (record.status === 'read') {
    await logCommunication(rfq._id, [{ type: 'whatsapp_read', supplier: entry.supplier?._id, supplierName, detail: `${WA_LABEL[record.purpose] || 'Message'} read on WhatsApp` }]);
  }
  if (record.status === 'failed') {
    await logCommunication(rfq._id, [{ type: 'whatsapp_failed', supplier: entry.supplier?._id, supplierName, detail: `WhatsApp ${String(WA_LABEL[record.purpose] || 'message').toLowerCase()} not delivered: ${record.error}` }]);
    // Not reached by email either: send the email instead (once), only to a supplier still asked to quote
    // (not withdrawn, and not one that has already quoted or declined in the meantime)
    const kind = { invitation: 'invitation', reminder: 'reminder', deadline: 'deadline' }[record.purpose];
    const stillAsked = !['withdrawn', 'quoted', 'declined'].includes(entry.responseStatus) && !entry.quoteReceived;
    if (kind && stillAsked && entry.emailStatus !== 'sent' && OPEN_STATUSES.includes(rfq.rfqStatus) && !emailBlocker() && supplierEmail(entry.supplier)) {
      const claim = await mongoose.model('WhatsAppMessage').updateOne({ _id: record._id, fallbackEmailed: false }, { $set: { fallbackEmailed: true } });
      // Never emailed before, so the supplier gets the full RFQ email (whatever the WhatsApp message was)
      if (claim.modifiedCount) await emailEntry(rfq, entry, 'invitation', { keepSentVia: true });
    }
  }
};

/** A supplier answered on WhatsApp: shown in the RFQ Activity and emailed to the buyer */
const onWhatsAppReply = async (record, { text, name }) => {
  const rfq = await loadRfq(record.docId).catch(() => null);
  if (!rfq) return;
  const entry = (rfq.suppliers || []).find((s) => String(s._id) === String(record.supplierEntry));
  const supplierName = entry?.supplier?.supplierName || name;
  await logCommunication(rfq._id, [{ type: 'whatsapp_reply', supplier: entry?.supplier?._id, supplierName, byName: name, detail: text }]);
  messaging.alertBuyer(
    rfq.createdBy?.email,
    `${supplierName} replied on WhatsApp about ${rfq.rfqNumber}`,
    `${supplierName} (${name}) wrote on WhatsApp about ${rfq.rfqNumber}:\n\n"${text}"\n\nAnswer from the WhatsApp Business app or by phone; the ERP does not send free-form replies.`
  );
};

let reminderTimer = null;
/** Start the automatic reminder job (every 30 minutes). Disable with RFQ_AUTO_REMINDERS=false. */
const startReminderScheduler = () => {
  if (reminderTimer || process.env.RFQ_AUTO_REMINDERS === 'false') return;
  const run = () => runAutoReminders().catch((error) => logger.error('RFQ reminder job failed', { error: error.message }));
  reminderTimer = setInterval(run, 30 * 60 * 1000);
  reminderTimer.unref();
  setTimeout(run, 60 * 1000).unref();
};

module.exports = {
  OPEN_STATUSES,
  getEmailStatus,
  emailBlocker,
  whatsappProblem,
  assertCanSend,
  channelsFor,
  queueInvitations,
  sendQueuedInvitations,
  sendWhatsAppInvitation,
  resendInvitation,
  sendReminders,
  getSupplierLink,
  regenerateSupplierLink,
  changeDeadline,
  addSuppliers,
  withdrawSupplier,
  runAutoReminders,
  startReminderScheduler,
  logCommunication,
  emailEntry,
  onWhatsAppStatus,
  onWhatsAppReply,
};
