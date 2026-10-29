const { Joi, patterns } = require("../../../validators");

/**
 * Correction entry schema
 */
const correctionEntrySchema = Joi.object({
  date: Joi.date().allow("", null),
  designerName: patterns.objectId.allow(null),
  revisionNo: Joi.number().integer().min(0).allow(null),
  reason: Joi.string().trim().max(500).allow("", null),
  otherReason: Joi.string().trim().max(200).allow("", null),
});

/**
 * Correction information schema
 */
const correctionInformationSchema = Joi.object({
  correctionRequire: Joi.string().trim().max(50).allow("", null),
  information: Joi.array().items(correctionEntrySchema).default([]),
  markAsFinalRevision: Joi.boolean().default(false),
  receivedApprovalDate: Joi.date().allow("", null),
  receivedTime: Joi.string().trim().max(20).allow("", null),
  receivedDesinerName: patterns.objectId.allow(null),
});

/**
 * NEW: Email recipients schema (Send Plate feature)
 */
const emailRecipientsSchema = Joi.object({
  sendToManual: Joi.boolean().default(false),
  sendToVendor: Joi.boolean().default(false),
  manualEmail: Joi.string().trim().email({ tlds: false }).allow("", null),
}).default({});

/**
 * Create DieDrawing validation schema
 */
const createDieDrawingSchema = Joi.object({
  jobCardNo: patterns.objectId.allow(null),
  designer: patterns.objectId.allow(null),
  vendorName: patterns.objectId.allow(null),

  mode: Joi.string().trim().max(50).allow("", null),
  reference: Joi.string().trim().max(200).allow("", null),
  sendingDate: Joi.date().allow("", null),
  sendingTime: Joi.string().trim().max(20).allow("", null),
  sendForApproval: Joi.boolean().allow(null),
  correctionInformation: correctionInformationSchema.default({}),
  approvalTime: Joi.string().trim().max(20).allow("", null),
  correctionTime: Joi.string().trim().max(20).allow("", null),
  dieDrawingStatus: Joi.string().trim().max(50).allow("", null),
  previousStatus: Joi.string().trim().max(50).allow("", null),
  status: patterns.status.default(1),

  // NEW fields
  sendPlate: Joi.string().valid("Yes", "No").default("No"),
  plateRequirements: Joi.string().trim().max(2000).allow("", null),
  emailRecipients: emailRecipientsSchema,
});

/**
 * Update DieDrawing validation schema
 */
const updateDieDrawingSchema = Joi.object({
  jobCardNo: patterns.objectId.allow(null),
  designer: patterns.objectId.allow(null),
  vendorName: patterns.objectId.allow(null),

  mode: Joi.string().trim().max(50).allow("", null),
  reference: Joi.string().trim().max(200).allow("", null),
  sendingDate: Joi.date().allow("", null),
  sendingTime: Joi.string().trim().max(20).allow("", null),
  sendForApproval: Joi.boolean().allow(null),
  correctionInformation: correctionInformationSchema.allow(null),
  approvalTime: Joi.string().trim().max(20).allow("", null),
  correctionTime: Joi.string().trim().max(20).allow("", null),
  dieDrawingStatus: Joi.string().trim().max(50).allow("", null),
  previousStatus: Joi.string().trim().max(50).allow("", null),
  status: patterns.status,

  // NEW fields
  sendPlate: Joi.string().valid("Yes", "No"),
  plateRequirements: Joi.string().trim().max(2000).allow("", null),
  emailRecipients: emailRecipientsSchema,
  _editReasons: Joi.any().optional(),
  editReasons: Joi.any().optional(),
}).unknown(true);

/**
 * NEW: Validation for the "Send Plate" action itself
 * (POST /die-drawing/:id/send-plate)
 */
const sendPlateSchema = Joi.object({
  plateRequirements: Joi.string().trim().max(2000).allow("", null),
  plateFileUrl: Joi.string().trim().allow("", null),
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

/**
 * NEW: Validation for Designer review actions
 * (POST /die-drawing/:id/designer-action)
 */
const designerActionSchema = Joi.object({
  action: Joi.string().valid("Approved", "Rejected", "Need Corrections").required(),
  comments: Joi.string().trim().max(2000).allow("", null),
  plateFileUrl: Joi.string().trim().allow("", null),
}).unknown(true);

module.exports = {
  createDieDrawingSchema,
  updateDieDrawingSchema,
  sendPlateSchema,
  designerActionSchema,
};