const { Joi, patterns } = require('../../../validators');

/**
 * Create supplier validation schema
 */
const createSupplierSchema = Joi.object({
  supplierCode: Joi.string().trim().max(50).allow('', null),
  supplierName: patterns.name.allow('', null),
  mailingName: Joi.string().trim().max(200).allow('', null),
  phoneNo: Joi.string().trim().max(15).allow('', null),
  officeAddress: Joi.string().trim().max(500).allow('', null),
  factoryAddress: Joi.string().trim().max(500).allow('', null),
  address: Joi.string().trim().max(500).allow('', null),
  country: Joi.object().allow(null),
  state: Joi.object().allow(null),
  city: Joi.object().allow(null),
  pincode: patterns.pincode.allow(null),
  email: patterns.email.allow('', null),
  website: Joi.string().trim().max(200).allow('', null),
  pan: Joi.string().trim().max(10).allow('', null),
  gstNo: Joi.string().trim().uppercase().max(15).allow('', null),
  gstRegistrationType: Joi.string().valid('registered', 'composition', 'unregistered', 'sez', 'overseas'),
  concernPersonName: patterns.name.allow('', null),
  concernPersonPhoneNo: Joi.string().trim().max(15).allow('', null),
  concernPersonEmail: patterns.email.allow('', null),
  paymentTerms: Joi.string().trim().max(200).allow('', null),
  whatsappNumber: Joi.string().trim().max(20).allow('', null),
  // Only "given" is taken from the screen; who and when are recorded by the server
  whatsappConsent: Joi.object({ given: Joi.boolean() }).unknown(true).allow(null),
  // Item types this supplier deals with
  itemTypes: Joi.array().items(
    Joi.string().valid('paper', 'ink', 'films', 'packing', 'other')
  ).default([]),
  status: patterns.status.default(1),
});

/**
 * Update supplier validation schema
 */
const updateSupplierSchema = createSupplierSchema.keys({
  status: patterns.status,
  // No default here: an update that leaves item types out keeps the saved ones (a default [] would erase them)
  itemTypes: Joi.array().items(Joi.string().valid('paper', 'ink', 'films', 'packing', 'other')),
});

// GSTIN well formed and agreeing with the state chosen (R2): checked on create and update
const { checkSupplierGst } = require('../../inventory/services/supplierTax');
const withGstCheck = (schema) => schema.custom((value, helpers) => {
  const problem = checkSupplierGst(value || {});
  return problem ? helpers.message(problem) : value;
});

/**
 * Duplicate check: only the fields used for matching
 */
const checkDuplicatesSchema = Joi.object({
  excludeId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).allow('', null),
  supplierName: Joi.string().trim().max(200).allow('', null),
  gstNo: Joi.string().trim().max(15).allow('', null),
  pan: Joi.string().trim().max(10).allow('', null),
  phoneNo: Joi.string().trim().max(30).allow('', null),
  concernPersonPhoneNo: Joi.string().trim().max(30).allow('', null),
  email: Joi.string().trim().max(200).allow('', null),
  concernPersonEmail: Joi.string().trim().max(200).allow('', null),
});

module.exports = {
  createSupplierSchema: withGstCheck(createSupplierSchema),
  updateSupplierSchema: withGstCheck(updateSupplierSchema),
  checkDuplicatesSchema,
};
