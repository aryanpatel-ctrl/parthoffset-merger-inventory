const { Joi } = require('../../../validators');

/**
 * Quotation Review (CS) validators. Select / re-award / drop-award take the RFQ's own bodies
 * (vendorRFQ.validator selectQuoteSchema, reawardSchema, dropAwardSchema).
 */
const objectId = Joi.string().pattern(/^[0-9a-fA-F]{24}$/).messages({ 'string.pattern.base': 'Invalid ID format' });

const idParamSchema = Joi.object({ id: objectId.required() });

const sendForReviewSchema = Joi.object({
  remarks: Joi.string().trim().max(1000).allow('', null),
});

const undoSelectionSchema = Joi.object({
  reason: Joi.string().trim().max(500).allow('', null),
});

const sendForPoSchema = Joi.object({
  acceptSubstitutes: Joi.boolean(),
});

const reasonText = (what) => Joi.string().trim().min(5).max(1000).required().messages({ 'any.required': what, 'string.min': `${what} (at least 5 characters)`, 'string.empty': what });

const sendBackSchema = Joi.object({ remark: reasonText('Say why it is sent back') });
const cancelSchema = Joi.object({ reason: reasonText('Give the reason for cancelling the review') });

module.exports = { idParamSchema, sendForReviewSchema, undoSelectionSchema, sendForPoSchema, sendBackSchema, cancelSchema };
