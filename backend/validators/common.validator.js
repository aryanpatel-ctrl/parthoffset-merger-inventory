const { Joi, patterns } = require('./index');

/**
 * Address schema (reusable)
 */
const addressSchema = Joi.object({
  address: patterns.longText,
  country: Joi.object().allow(null),
  state: Joi.object().allow(null),
  city: Joi.object().allow(null),
  district: Joi.string().trim().max(100).allow('', null),
  pincode: patterns.pincode.allow(null),
}).allow(null);

/**
 * Contact person schema (reusable)
 */
const contactPersonSchema = Joi.object({
  name: patterns.name.allow('', null),
  phone: patterns.phone.allow('', null),
  email: patterns.email.allow('', null),
}).allow(null);

/**
 * Batch schema (reusable for orders)
 */
const batchSchema = Joi.object({
  batchNo: Joi.string().trim(),
  quantity: patterns.positiveNumber,
  remarks: patterns.text.allow('', null),
});

module.exports = {
  addressSchema,
  contactPersonSchema,
  batchSchema,
};
