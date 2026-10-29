/**
 * Reminders to suppliers while a PO they have stays on hold (e.g. the client's payment is pending): every
 * `po_hold_reminder_days` days (setting, default 3) after the hold or the last reminder, the way the PO was sent
 * (poCommunication.sendHoldNotice). Each reminder is claimed with a conditional write first, so two servers or a
 * restart never send the same reminder twice.
 */
const mongoose = require('mongoose');
const logger = require('../../../core/utils/logger');
const { STATUS } = require('../../../core/config/constants');
const { numberSetting } = require('./inventorySettings.service');

const DEFAULT_DAYS = 3;
const PurchaseOrder = () => mongoose.model('PurchaseOrder');
let timer = null;

const reminderDays = async () => {
  const setting = await mongoose.model('InventorySettings').findOne({ settingKey: 'po_hold_reminder_days', status: { $ne: STATUS.DELETED } }).lean();
  const days = numberSetting(setting, DEFAULT_DAYS);
  return days >= 1 ? days : DEFAULT_DAYS;
};

/** Send the reminders that are due now. @returns {{ due, sent }} */
const runDue = async (now = new Date()) => {
  const days = await reminderDays();
  const before = new Date(now.getTime() - days * 864e5);
  const due = await PurchaseOrder().find({
    status: { $ne: STATUS.DELETED },
    'hold.active': true,
    sentToVendorAt: { $ne: null },
    poStatus: { $nin: ['cancelled', 'received', 'closed'] },
    $or: [{ 'hold.remindedAt': { $lte: before } }, { 'hold.remindedAt': null, 'hold.at': { $lte: before } }],
  }).select('_id poNumber hold').limit(100).lean();
  let sent = 0;
  for (const po of due) {
    // eslint-disable-next-line no-await-in-loop
    const claimed = await PurchaseOrder().updateOne(
      { _id: po._id, 'hold.active': true, 'hold.remindedAt': po.hold?.remindedAt || null },
      { $set: { 'hold.remindedAt': now }, $inc: { 'hold.reminders': 1 } }
    );
    if (!claimed.modifiedCount) continue;
    try {
      // eslint-disable-next-line no-await-in-loop
      const result = await require('./poCommunication.service').sendHoldNotice(po._id, 'reminder', null);
      if (result.sent) sent += 1;
    } catch (error) {
      logger.error('PO hold reminder failed', { poNumber: po.poNumber, error: error.message });
    }
  }
  if (due.length) logger.info('PO hold reminders', { due: due.length, sent, everyDays: days });
  return { due: due.length, sent };
};

/** Hourly (the first run a minute after start) */
const start = ({ intervalMs = 60 * 60 * 1000 } = {}) => {
  if (timer || process.env.PO_HOLD_REMINDERS === 'false') return;
  const run = () => runDue().catch((error) => logger.error('PO hold reminder job failed', { error: error.message }));
  timer = setInterval(run, intervalMs);
  timer.unref();
  setTimeout(run, 60 * 1000).unref();
};

module.exports = { runDue, start, reminderDays, DEFAULT_DAYS };
