const { Joi, patterns } = require('../../../validators');

/**
 * Create Emboss validation schema
 */
const createEmbossSchema = Joi.object({
  artWorkId: patterns.objectId.allow('', null),
  jobCardNo: patterns.objectId.allow('', null),
  jobCardNos: Joi.array().items(patterns.objectId.allow('', null)).allow(null),
  selectedEmbossIds: Joi.array().items(patterns.objectId.allow('', null)).allow(null),
  secondaryEmbossIds: Joi.array().items(patterns.objectId.allow('', null)).allow(null),
  mode: Joi.string().trim().allow('', null).default("new"),
  sendForBlockMaking: Joi.boolean().allow(null),
  reference: Joi.string().trim().max(500).allow('', null),
  productId: patterns.objectId.allow('', null),
  emboss: Joi.string().trim().allow('', null),
  embossType: Joi.array().items(Joi.string().allow('', null)).allow(null),
  vendorId: Joi.alternatives().try(patterns.objectId, Joi.string().trim()).allow('', null),
  vendorName: Joi.alternatives().try(patterns.objectId, Joi.string().trim()).allow('', null),
  upsEmboss: Joi.alternatives().try(Joi.string().trim(), Joi.number()).allow('', null),
  ups: Joi.alternatives().try(Joi.string().trim(), Joi.number()).allow('', null),
  designerId: patterns.objectId.allow('', null),
  designerName: Joi.string().trim().max(200).allow('', null),
  date: Joi.alternatives().try(Joi.date(), Joi.string().trim()).allow('', null),
  userId: patterns.objectId.allow('', null),
  sendForBlock: Joi.string().trim().allow('', null),
  embossDesc: Joi.string().trim().allow('', null),
  embossStatus: Joi.string().trim().max(50).allow('', null),
  sendPlate: Joi.string().allow('', null).default("No"),
  plateStatus: Joi.string().trim().max(50).allow('', null).default("Not Sent"),
  plateFileUrl: Joi.string().trim().allow('', null),
  plateRequirements: Joi.string().trim().max(2000).allow('', null),
  emailRecipients: Joi.object({
    sendToVendor: Joi.boolean().default(false),
    sendToManual: Joi.boolean().default(false),
    manualEmail: Joi.string().trim().email({ tlds: false }).allow('', null),
  }).allow(null),
  status: patterns.status.default(1),
}).unknown(true);

/**
 * Update Emboss validation schema
 */
const updateEmbossSchema = Joi.object({
  artWorkId: Joi.alternatives().try(patterns.objectId, Joi.string().trim().allow('', null), Joi.object().allow(null)).allow('', null),
  jobCardNo: Joi.alternatives().try(patterns.objectId, Joi.string().trim().allow('', null), Joi.object().allow(null)).allow('', null),
  jobCardNos: Joi.array().items(Joi.alternatives().try(patterns.objectId, Joi.object(), Joi.string().trim())).allow(null),
  selectedEmbossIds: Joi.array().items(Joi.alternatives().try(patterns.objectId, Joi.object(), Joi.string().trim())).allow(null),
  secondaryEmbossIds: Joi.array().items(Joi.alternatives().try(patterns.objectId, Joi.object(), Joi.string().trim())).allow(null),
  mode: Joi.string().trim().allow('', null),
  sendForBlockMaking: Joi.boolean().allow(null),
  reference: Joi.string().trim().max(500).allow('', null),
  referenceId: Joi.string().trim().max(500).allow('', null),
  referenceFront: Joi.string().trim().max(500).allow('', null),
  referenceBack: Joi.string().trim().max(500).allow('', null),
  productId: Joi.alternatives().try(patterns.objectId, Joi.string().trim().allow('', null), Joi.object().allow(null)).allow('', null),
  emboss: Joi.string().trim().allow('', null),
  embossType: Joi.alternatives().try(Joi.array().items(Joi.string().allow('', null)), Joi.string().allow('', null)).allow(null),
  vendorId: Joi.alternatives().try(patterns.objectId, Joi.string().trim()).allow('', null),
  vendorName: Joi.alternatives().try(patterns.objectId, Joi.string().trim()).allow('', null),
  upsEmboss: Joi.alternatives().try(Joi.string().trim(), Joi.number()).allow('', null),
  ups: Joi.alternatives().try(Joi.string().trim(), Joi.number()).allow('', null),
  designerId: Joi.alternatives().try(patterns.objectId, Joi.string().trim().allow('', null), Joi.object().allow(null)).allow('', null),
  designerName: Joi.alternatives().try(patterns.objectId, Joi.string().trim().allow('', null), Joi.object().allow(null)).allow('', null),
  date: Joi.alternatives().try(Joi.date(), Joi.string().trim()).allow('', null),
  userId: Joi.alternatives().try(patterns.objectId, Joi.string().trim().allow('', null), Joi.object().allow(null)).allow('', null),
  sendForBlock: Joi.string().trim().allow('', null),
  embossDesc: Joi.string().trim().allow('', null),
  embossStatus: Joi.string().trim().max(50).allow('', null),
  sendPlate: Joi.string().allow('', null),
  plateStatus: Joi.string().trim().max(50).allow('', null),
  plateFileUrl: Joi.string().trim().allow('', null),
  plateRequirements: Joi.string().trim().max(2000).allow('', null),
  items: Joi.array().items(Joi.object().unknown(true)).allow(null),
  emailRecipients: Joi.object({
    sendToVendor: Joi.boolean().default(false),
    sendToManual: Joi.boolean().default(false),
    manualEmail: Joi.string().trim().email({ tlds: false }).allow('', null),
  }).allow(null),
  status: Joi.alternatives().try(Joi.number(), Joi.string().trim()).allow('', null),
  _editReasons: Joi.any().optional(),
  editReasons: Joi.any().optional(),
}).unknown(true);

const sendPlateSchema = Joi.object({
  plateRequirements: Joi.string().trim().max(2000).allow("", null),
  plateFileUrl: Joi.string().trim().allow("", null),
  embossImage: Joi.string().trim().allow("", null),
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
  createEmbossSchema,
  updateEmbossSchema,
  sendPlateSchema,
};
