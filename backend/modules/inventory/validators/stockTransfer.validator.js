const { Joi } = require('../../../validators');
const { notAfterToday } = require('../../../core/utils/businessDate'); // today = company time zone, not UTC

const objectId = Joi.string().pattern(/^[0-9a-fA-F]{24}$/);
const lineSchema = Joi.object({
  inventoryStock: objectId.required().messages({ 'any.required': 'Choose the stock row to move' }),
  quantity: Joi.number().positive().required().messages({ 'any.required': 'Quantity is required', 'number.positive': 'Quantity must be more than 0' }),
  remarks: Joi.string().trim().max(300).allow('', null),
});
const base = {
  purpose: Joi.string().valid('putaway', 'transfer', 'release_from_quarantine', 'scrap'),
  fromLocation: objectId.allow(null, ''),
  toLocation: objectId.allow(null, ''),
  // A transfer posts on its date (back-dated: checked against the stock on that date); never a future date
  transferDate: Joi.date().iso().custom(notAfterToday).messages({ 'date.max': 'The transfer date cannot be in the future' }),
  reason: Joi.string().trim().max(500).allow('', null),
  items: Joi.array().items(lineSchema).min(1),
};
// Optional: one id per form submission, so a double click / retry returns the transfer already created
const createSchema = Joi.object({ ...base, items: base.items.required(), clientRequestId: Joi.string().trim().max(64).allow(null, '') });
const updateSchema = Joi.object(base);
const cancelSchema = Joi.object({ reason: Joi.string().trim().min(5).max(500).required() });
const idParamSchema = Joi.object({ id: objectId.required() });

module.exports = { createSchema, updateSchema, cancelSchema, idParamSchema };
