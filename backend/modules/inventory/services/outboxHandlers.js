/**
 * Inventory side effects carried out by the outbox worker (core/utils/outbox.js). Each handler must be safe to run
 * again (the worker retries on failure): status writes are conditional, e-mails are sent by services that record
 * what was sent.
 *
 * Required once at start-up (server.js) so the handlers are registered before the worker runs.
 */
const mongoose = require('mongoose');
const outbox = require('../../../core/utils/outbox');
const logger = require('../../../core/utils/logger');

const JobCardGenerate = () => mongoose.model('JobCardGenerate');

/**
 * MR approved with every item in stock: the Job Card may start (P-07). Conditional, so a retried or replayed event is
 * harmless: nothing happens when the MR was cancelled / rejected in the meantime (events can run out of order after a
 * retry), and a Job Card that already moved on (complete) is not pulled back.
 */
outbox.registerHandler('jobCard.mrApproved', async ({ jobCardId, mrId, requisitionNo, userId }) => {
  const mr = await mongoose.model('MaterialRequisition').findOne({ _id: mrId, status: { $ne: 2 } }).select('mrStatus').lean();
  if (!mr || ['cancelled', 'rejected'].includes(mr.mrStatus)) {
    logger.info('Job Card not updated: its MR is no longer approved', { jobCardId, mrId, requisitionNo, mrStatus: mr?.mrStatus || null });
    return;
  }
  const r = await JobCardGenerate().updateOne(
    { _id: jobCardId, jobCardStatus: { $in: ['pending', 'stock_shortfall'] } },
    { $set: { jobCardStatus: 'stock_available', stockRemarks: `Stock approved via MR ${requisitionNo}`, updatedBy: userId } }
  );
  logger.info('Job Card status updated to stock_available', { jobCardId, mrId, requisitionNo, matched: r.matchedCount });
});

/** MR cancelled: the Job Card no longer has an MR (so one can be raised again) */
outbox.registerHandler('jobCard.mrCancelled', async ({ jobCardId, mrId, userId }) => {
  await JobCardGenerate().updateOne(
    { _id: jobCardId, materialRequisitionId: mrId },
    { $set: { mrCreated: false, updatedBy: userId } }
  );
});

/**
 * PO cancelled: tell the supplier that received it. Retried only for a temporary failure (mail server / Meta not
 * reachable): a wrong address does not get better (review finding 2026-10-29). Each channel's cancellation goes out
 * once, so a retry for the email never sends the WhatsApp message again.
 */
outbox.registerHandler('po.cancellationEmail', async ({ poId, reason, userId }) => {
  const result = await require('./poCommunication.service').sendCancellationEmail(poId, reason, userId);
  if (result?.temporary) throw new Error(result.failed.join('; '));
  return result;
});

/** PO put on hold / resumed: tell the supplier that has it (the way the PO was sent); `only`: these channels */
outbox.registerHandler('po.holdNotice', async ({ poId, kind, userId, only }) => {
  const result = await require('./poCommunication.service').sendHoldNotice(poId, kind, userId, { only: Array.isArray(only) ? only : null });
  // Retried only when nothing went out (a partial success is not sent twice) and the failure is temporary
  if (result && !result.sent && result.temporary) throw new Error(result.failed.join('; '));
  return result;
});

/**
 * RFQ sent / suppliers added (owner request 2026-10-28): the RFQ email / WhatsApp to each supplier, in the background
 * and several at once, so the Send button does not wait for them (rfqCommunication.queueInvitations)
 */
outbox.registerHandler('rfq.sendInvitations', (payload, event) => require('./rfqCommunication.service').sendQueuedInvitations(payload, event));

/** PO sent to the supplier: its email / WhatsApp with the PDF, in the background (poCommunication.queueOrder) */
outbox.registerHandler('po.sendOrder', (payload, event) => require('./poCommunication.service').sendQueuedOrder(payload, event));

module.exports = outbox;
