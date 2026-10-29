const { Joi, patterns } = require('../../../validators');

/**
 * Create vendor validation schema
 */
const createVendorSchema = Joi.object({
  vendorCode: Joi.string().trim().max(50).allow('', null),
  vendorName: patterns.name.allow('', null),
  mailingName: Joi.string().trim().max(200).allow('', null),
  phoneNo: Joi.string().trim().max(15).allow('', null),
  officeAddress: Joi.string().trim().max(500).allow('', null),
  factoryAddress: Joi.string().trim().max(500).allow('', null),
  address: Joi.string().trim().max(500).allow('', null),
  country: Joi.alternatives().try(Joi.object(), Joi.string().allow('', null)).allow(null),
  state: Joi.alternatives().try(Joi.object(), Joi.string().allow('', null)).allow(null),
  city: Joi.alternatives().try(Joi.object(), Joi.string().allow('', null)).allow(null),
  pincode: patterns.pincode.allow('', null),
  email: Joi.string().trim().email().lowercase().required().messages({
    'any.required': 'Email is required.',
    'string.empty': 'Email is required.',
    'string.email': 'Please enter a valid email address.'
  }),
  website: Joi.string().trim().max(200).allow('', null),
  pan: Joi.string().trim().max(10).allow('', null),
  gstNo: Joi.string().trim().max(15).allow('', null),
  concernPersonName: patterns.name.allow('', null),
  concernPersonPhoneNo: Joi.string().trim().max(15).allow('', null),
  concernPersonEmail: Joi.alternatives().try(Joi.string().trim().email().lowercase(), Joi.string().allow('', null)).allow(null),
  paymentTerms: Joi.string().trim().max(200).allow('', null),
  status: Joi.alternatives().try(Joi.number(), Joi.string()).default(1),
  machineId: Joi.string().trim().pattern(/^[0-9a-fA-F]{24}$/).allow('', null),
}).unknown(true);

/**
 * Update vendor validation schema
 */
const updateVendorSchema = createVendorSchema.keys({
  status: Joi.alternatives().try(Joi.number(), Joi.string()),
}).unknown(true);

module.exports = {
  createVendorSchema,
  updateVendorSchema,
};
