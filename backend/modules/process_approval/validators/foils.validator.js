const { Joi, patterns } = require('../../../validators');

/**
 * Create Foils validation schema
 */
const createFoilsSchema = Joi.object({
  artWorkId: patterns.objectId.allow('', null),
  jobCardNo: patterns.objectId.allow('', null),
  jobCardNos: Joi.array().items(patterns.objectId.allow('', null)).allow(null),
  selectedFoilIds: Joi.array().items(patterns.objectId.allow('', null)).allow(null),
  secondaryFoilIds: Joi.array().items(patterns.objectId.allow('', null)).allow(null),
  productId: patterns.objectId.allow('', null),
  vendorName: Joi.alternatives().try(patterns.objectId, Joi.string().trim()).allow('', null),
  vendorId: Joi.alternatives().try(patterns.objectId, Joi.string().trim()).allow('', null),
  userId: patterns.objectId.allow('', null),

  mode: Joi.string().trim().max(50).allow('', null),
  modeFront: Joi.string().trim().max(50).allow('', null),
  modeBack: Joi.string().trim().max(50).allow('', null),
  sendForBlockMaking: Joi.boolean().allow(null),
  reference: Joi.string().trim().max(200).allow('', null),
  referenceFront: Joi.string().trim().max(200).allow('', null),
  referenceBack: Joi.string().trim().max(200).allow('', null),
  foilsFront: Joi.string().trim().max(100).allow('', null),
  foilsBack: Joi.string().trim().max(100).allow('', null),
  designerName: Joi.string().trim().max(200).allow('', null),
  upsFoilsFront: Joi.alternatives().try(Joi.string().trim(), Joi.number()).allow('', null),
  upsFoilsBack: Joi.alternatives().try(Joi.string().trim(), Joi.number()).allow('', null),
  ups: Joi.alternatives().try(Joi.string().trim(), Joi.number()).allow('', null),
  date: Joi.alternatives().try(Joi.date(), Joi.string().trim()).allow('', null),
  foilsFrontDesc: Joi.string().trim().max(500).allow('', null),
  foilsBackDesc: Joi.string().trim().max(500).allow('', null),
  foilsColorFront: Joi.string().trim().max(100).allow('', null),
  foilsColorBack: Joi.string().trim().max(100).allow('', null),
  foilsStatus: Joi.string().trim().max(50).allow('', null),
  status: patterns.status.default(1),
}).unknown(true);

/**
 * Update Foils validation schema
 */
const updateFoilsSchema = Joi.object({
  artWorkId: Joi.alternatives().try(patterns.objectId, Joi.string().trim().allow('', null), Joi.object().allow(null)).allow('', null),
  jobCardNo: Joi.alternatives().try(patterns.objectId, Joi.string().trim().allow('', null), Joi.object().allow(null)).allow('', null),
  productId: Joi.alternatives().try(patterns.objectId, Joi.string().trim().allow('', null), Joi.object().allow(null)).allow('', null),
  vendorName: Joi.alternatives().try(patterns.objectId, Joi.string().trim()).allow('', null),
  vendorId: Joi.alternatives().try(patterns.objectId, Joi.string().trim()).allow('', null),
  userId: Joi.alternatives().try(patterns.objectId, Joi.string().trim().allow('', null), Joi.object().allow(null)).allow('', null),

  mode: Joi.string().trim().max(50).allow('', null),
  modeFront: Joi.string().trim().max(50).allow('', null),
  modeBack: Joi.string().trim().max(50).allow('', null),
  sendForBlockMaking: Joi.boolean().allow(null),
  reference: Joi.string().trim().max(500).allow('', null),
  referenceId: Joi.string().trim().max(500).allow('', null),
  referenceFront: Joi.string().trim().max(500).allow('', null),
  referenceBack: Joi.string().trim().max(500).allow('', null),
  foilsFront: Joi.any().allow('', null),
  foilsBack: Joi.any().allow('', null),
  designerName: Joi.alternatives().try(patterns.objectId, Joi.string().trim().allow('', null), Joi.object().allow(null)).allow('', null),
  upsFoilsFront: Joi.alternatives().try(Joi.string().trim(), Joi.number()).allow('', null),
  upsFoilsBack: Joi.alternatives().try(Joi.string().trim(), Joi.number()).allow('', null),
  ups: Joi.alternatives().try(Joi.string().trim(), Joi.number()).allow('', null),
  date: Joi.alternatives().try(Joi.date(), Joi.string().trim()).allow('', null),
  foilsFrontDesc: Joi.string().trim().max(500).allow('', null),
  foilsBackDesc: Joi.string().trim().max(500).allow('', null),
  foilsColorFront: Joi.string().trim().max(100).allow('', null),
  foilsColorBack: Joi.string().trim().max(100).allow('', null),
  foilsStatus: Joi.string().trim().max(50).allow('', null),
  items: Joi.array().items(Joi.object().unknown(true)).allow(null),
  status: Joi.alternatives().try(Joi.number(), Joi.string().trim()).allow('', null),
  _editReasons: Joi.any().optional(),
  editReasons: Joi.any().optional(),
}).unknown(true);

const sendPlateSchema = Joi.object({
  plateRequirements: Joi.string().trim().max(2000).allow("", null),
  plateFileUrl: Joi.string().trim().allow("", null),
  foilsImage: Joi.string().trim().allow("", null),
  vendorName: Joi.string().allow(null, ""),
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
  createFoilsSchema,
  updateFoilsSchema,
  sendPlateSchema,
};
