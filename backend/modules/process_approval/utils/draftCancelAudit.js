const mongoose = require('mongoose');
const logger = require('../../../core/utils/logger');

const STATUS_FIELD = { Foils: 'foilsStatus', Emboss: 'embossStatus' };

/**
 * The audit entry of a Draft entry cancelled (Foils / Emboss: the Draft tab's Cancel or Delete puts the draft and the
 * entries saved with it back to pending in one updateMany, which the audit plugin does not record). The services call
 * it after the change, so a failure to write it is logged and never fails the cancel that already happened.
 * @param {Object} doc - the draft as it was before the cancel
 * @param {string} reason - the reason given on the Cancel / Delete
 * @param {Object|string} userId - who cancelled (the request's user, or its id)
 * @param {'Foils'|'Emboss'} moduleName
 */
const createDraftCancelAuditLog = async (doc, reason, userId, moduleName) => {
  try {
    const statusField = STATUS_FIELD[moduleName] || 'status';
    const previous = doc?.toObject ? doc.toObject() : { ...doc };
    delete previous.__v;
    const id = userId?._id || userId || null;
    let userName = userId?.name || userId?.userName || null;
    if (!userName && id && mongoose.Types.ObjectId.isValid(String(id))) {
      const user = await mongoose.model('User').findById(id).select('name userName').lean();
      userName = user?.name || user?.userName || null;
    }
    await mongoose.model('AuditLog').create({
      action: 'CANCEL',
      moduleName,
      documentId: previous._id,
      previousData: previous,
      newData: { [statusField]: 'pending' },
      changedFields: [statusField],
      userId: id,
      userName,
      reason: reason || null,
      status: 1,
    });
  } catch (error) {
    logger.error(`${moduleName} draft cancel: audit entry not written`, { id: String(doc?._id), error: error.message });
  }
};

module.exports = { createDraftCancelAuditLog };
