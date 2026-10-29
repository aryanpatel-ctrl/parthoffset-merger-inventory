const { Joi, patterns } = require('../../../validators');

/**
 * Create CoatingPlate validation schema
 */
const createCoatingPlateSchema = Joi.object({
  jobCardNo: patterns.objectId.allow(null),

  designerName: Joi.string().trim().max(200).allow('', null),
  plateType: Joi.string().trim().max(100).allow('', null),
  vendorName: Joi.string().trim().max(200).allow('', null),
  coatingPlateMachine: Joi.string().trim().max(200).allow('', null),
  date: Joi.date().max('now').messages({
    'date.max': 'Future date is not allowed.',
  }).allow(null),

  noOfPlate: Joi.number().integer().min(0).allow(null),
  extraPlate: Joi.boolean().allow(null),
  noOfExtraPlates: Joi.number().integer().min(0).default(0),
  colorCode: Joi.string().trim().max(100).allow('', null),
  extraPlateReason: Joi.string().trim().max(500).allow('', null),
  otherReason: Joi.string().trim().max(500).allow('', null),
  extraPlateDate: Joi.date().max('now').messages({
    'date.max': 'Future date is not allowed.',
  }).allow(null),

  coatingPlateStatus: Joi.string().trim().max(50).allow('', null),
  previousStatus: Joi.string().trim().max(50).allow('', null),
  status: patterns.status.default(1),
}).unknown(true);

/**
 * Update CoatingPlate validation schema
 */
const updateCoatingPlateSchema = Joi.object({
  jobCardNo: patterns.objectId.allow(null),

  designerName: Joi.string().trim().max(200).allow('', null),
  plateType: Joi.string().trim().max(100).allow('', null),
  vendorName: Joi.string().trim().max(200).allow('', null),
  coatingPlateMachine: Joi.string().trim().max(200).allow('', null),
  date: Joi.date().max('now').messages({
    'date.max': 'Future date is not allowed.',
  }).allow(null),

  noOfPlate: Joi.number().integer().min(0).allow(null),
  extraPlate: Joi.boolean().allow(null),
  noOfExtraPlates: Joi.number().integer().min(0).allow(null),
  colorCode: Joi.string().trim().max(100).allow('', null),
  extraPlateReason: Joi.string().trim().max(500).allow('', null),
  otherReason: Joi.string().trim().max(500).allow('', null),
  extraPlateDate: Joi.date().max('now').messages({
    'date.max': 'Future date is not allowed.',
  }).allow(null),

  coatingPlateStatus: Joi.string().trim().max(50).allow('', null),
  previousStatus: Joi.string().trim().max(50).allow('', null),
  status: patterns.status,
  _editReasons: Joi.any().optional(),
  editReasons: Joi.any().optional(),
}).unknown(true);

const sendPlateSchema = Joi.object({
  plateRequirements: Joi.string().trim().max(2000).allow("", null),
  plateFileUrl: Joi.string().trim().allow("", null),
  vendorName: Joi.string().allow(null, ""),
  coatingPlateMachine: Joi.string().trim().max(200).allow('', null),
  emailRecipients: Joi.object({
    sendToManual: Joi.boolean().default(false),
    sendToVendor: Joi.boolean().default(false),
    manualEmail: Joi.string().trim().allow("", null),
  })
    .required()
    .custom((value, helpers) => {
      if (!value.sendToManual && !value.sendToVendor) {
        return helpers.error("any.custom", {
          message: "Select at least one email recipient (Vendor or Any Other(CC)).",
        });
      }
      return value;
    }, "at least one recipient validation"),
}).unknown(true);

module.exports = {
  createCoatingPlateSchema,
  updateCoatingPlateSchema,
  sendPlateSchema,
};
