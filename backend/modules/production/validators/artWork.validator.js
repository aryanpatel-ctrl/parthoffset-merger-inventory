const { Joi, patterns } = require('../../../validators');

/**
 * Batch schema for artwork batches
 */
const batchSchema = Joi.object({
  batchName: Joi.string().trim().max(100).allow('', null),
  qty: Joi.number().integer().min(0).allow(null),
  mfgDate: Joi.date().allow('', null),
  expDate: Joi.date().allow('', null),
}).unknown(true);

/**
 * Correction information entry schema
 */
const correctionEntrySchema = Joi.object({
  date: Joi.date().allow(null),
  designerName: patterns.objectId.allow(null),
  revisionNo: Joi.number().integer().min(0).allow(null),
  reason: Joi.string().trim().max(500).allow('', null),
  otherReason: Joi.string().trim().max(100).allow('', null),
}).unknown(true);

/**
 * Send for approval schema
 */
const googleDrivePattern = /^(https?:\/\/)?((drive\.google\.com\/(file\/d\/|drive\/folders\/|open))|(docs\.google\.com\/(document\/d\/|spreadsheets\/d\/|presentation\/d\/)))/i;

const sendForApprovalSchema = Joi.object({
  status: Joi.string().trim().max(50).allow('', null),
  email: Joi.string().email({ tlds: { allow: false } }).allow('', null),
  designerName: patterns.objectId.allow(null),
  googleDriveLink: Joi.string().pattern(googleDrivePattern).messages({
    'string.pattern.base': 'Please enter a valid Google Drive file or folder link before sending the artwork to the client.'
  }).allow('', null),
  googleDriveLinks: Joi.array().items(
    Joi.string().pattern(googleDrivePattern).messages({
      'string.pattern.base': 'Please enter a valid Google Drive file or folder link before sending the artwork to the client.'
    })
  ).allow(null),
  artworkPages: Joi.array().allow(null),
  date: Joi.date().allow(null),
  dateAndTime: Joi.date().allow(null),
  viewerEmails: Joi.array().items(Joi.string().email({ tlds: { allow: false } }).allow('', null)).allow(null),
}).unknown(true);

/**
 * Correction information schema
 */
const correctionInformationSchema = Joi.object({
  correctionRequire: Joi.string().trim().max(100).allow('', null),
  information: Joi.array().items(correctionEntrySchema).default([]),
  markAsFinalRevision: Joi.boolean().default(false),
  receivedApprovalDate: Joi.date().allow(null),
  receivedDesinerName: patterns.objectId.allow(null),
}).unknown(true);

/**
 * Create ArtWork validation schema
 */
const createArtWorkSchema = Joi.object({
  // Auto-generated fields (optional for manual creation)
  artWorkNo: Joi.string().trim().max(50).allow('', null),
  sobNo: Joi.string().trim().max(50).allow('', null),

  // Date fields
  date: Joi.date().allow('',null),
  poDate: Joi.date().allow('',null),

  // References
  orderMode: patterns.objectId.allow(null),
  client: patterns.objectId.allow(null),
  product: patterns.objectId.allow(null),
  category: patterns.objectId.allow(null),
  paperType: patterns.objectId.allow(null),
  salesOrderBookingId: patterns.objectId.allow(null),

  // Order details
  poNo: Joi.string().trim().max(20).allow('', null),
  gsm: Joi.number().min(0).allow(null),
  totalQuantity: Joi.number().integer().min(0).allow(null),

  // Artwork details
  artWork: Joi.string().trim().max(200).allow('', null),
  artWorkNumber: Joi.string().trim().max(20).allow('', null),
  clientArtWorkNumber: Joi.string().trim().max(50).allow('', null),
  reference: Joi.string().trim().max(100).allow('', null),

  // Batches
  batches: Joi.array().items(batchSchema).default([]),

  // Approval workflow
  sendForApproval: sendForApprovalSchema.default({}),
  correctionInformation: correctionInformationSchema.default({}),
  versions: Joi.array().allow(null),

  // Other fields
  extraNotes: Joi.string().trim().max(500).allow('', null),
  comment: Joi.string().trim().max(1000).allow('', null),

  // Status
  artWorkStatus: Joi.string().valid('pending', 'approved', 'rejected', 'correction_required', 'approval_pending').allow('', null),
  status: patterns.status.default(1),

  // NVZ multi-select field
  nvz: Joi.array().items(
    Joi.string().valid('No', 'Batch No', 'Side Pesting', 'Bottom Pesting', 'Flap Overseal', 'Other')
  ).min(1).messages({
    'array.min': 'NVZ is required.',
    'any.required': 'NVZ is required.'
  }).required(),

  // Other NVZ (required only when NVZ includes "Other")
  otherNvz: Joi.string().trim().max(100).allow('', null).default(''),

  // Artwork image (required when markAsFinalRevision is true)
  artworkImage: Joi.string().allow('', null),
}).custom((value, helpers) => {
  const nvz = Array.isArray(value.nvz) ? value.nvz : [];
  const includesOther = nvz.includes('Other');
  const otherNvz = String(value.otherNvz ?? '');

  if (includesOther && otherNvz.trim() === '') {
    return helpers.message('Other NVZ is required when NVZ includes Other.');
  }
  if (!includesOther && otherNvz.trim() !== '') {
    return helpers.message('Other NVZ must be empty unless NVZ includes Other.');
  }
  return value;
}, 'NVZ/Other NVZ validation');

/**
 * Update ArtWork validation schema
 */
const updateArtWorkSchema = Joi.object({
  // Date fields
  date: Joi.date().allow('',null),
  poDate: Joi.date().allow('',null),

  // References
  orderMode: patterns.objectId.allow(null),
  client: patterns.objectId.allow(null),
  product: patterns.objectId.allow(null),
  category: patterns.objectId.allow(null),
  paperType: patterns.objectId.allow(null),

  // Order details
  poNo: Joi.string().trim().max(20).allow('', null),
  gsm: Joi.number().min(0).allow(null),
  totalQuantity: Joi.number().integer().min(0).allow(null),

  // Artwork details
  artWork: Joi.string().trim().max(200).allow('', null),
  artWorkNumber: Joi.string().trim().max(20).allow('', null),
  clientArtWorkNumber: Joi.string().trim().max(50).allow('', null),
  reference: Joi.string().trim().max(100).allow('', null),

  // Batches
  batches: Joi.array().items(batchSchema).allow(null),

  // Approval workflow
  sendForApproval: sendForApprovalSchema.allow(null),
  correctionInformation: correctionInformationSchema.allow(null),
  versions: Joi.array().allow(null),
  currentVersion: Joi.number().integer().min(1).allow(null),

  // Other fields
  extraNotes: Joi.string().trim().max(500).allow('', null),
  comment: Joi.string().trim().max(1000).allow('', null),

  // Status transitions
  artWorkStatus: Joi.string().allow('', null),
  status: patterns.status,

  // NVZ multi-select field
  nvz: Joi.array().items(
    Joi.string().valid('No', 'Batch No', 'Side Pesting', 'Bottom Pesting', 'Flap Overseal', 'Other')
  ).min(1).messages({
    'array.min': 'NVZ is required.'
  }).allow(null),

  // Other NVZ (required only when NVZ includes "Other")
  otherNvz: Joi.string().trim().max(100).allow('', null),

  // Artwork image
  artworkImage: Joi.string().allow('', null),
}).unknown(true).custom((value, helpers) => {
  // For update, validate only when nvz is present in payload (PUT/PATCH may be partial)
  if (!Object.prototype.hasOwnProperty.call(value, 'nvz')) return value;

  const nvz = Array.isArray(value.nvz) ? value.nvz : [];
  const includesOther = nvz.includes('Other');
  const otherNvz = String(value.otherNvz ?? '');

  if (includesOther && otherNvz.trim() === '') {
    return helpers.message('Other NVZ is required when NVZ includes Other.');
  }
  if (!includesOther && otherNvz.trim() !== '') {
    return helpers.message('Other NVZ must be empty unless NVZ includes Other.');
  }
  return value;
}, 'NVZ/Other NVZ validation');

/**
 * Cancel Approval schema
 */
const cancelApprovalSchema = Joi.object({
  reason: Joi.string().trim().allow('', null),
  reasons: Joi.alternatives().try(
    Joi.array().items(Joi.string().trim()).min(1),
    Joi.string().trim()
  ).messages({
    'any.required': 'Cancellation reason is required'
  }),
  otherReason: Joi.string().trim().max(500).allow('', null),
}).unknown(true).custom((value, helpers) => {
  const rawReasons = value.reasons || value.reason;
  const reasons = Array.isArray(rawReasons) ? rawReasons : (rawReasons ? [rawReasons] : []);
  if (reasons.length === 0) {
    return helpers.message('Cancellation reason is required.');
  }
  const includesOther = reasons.includes('Other');
  const otherReason = String(value.otherReason ?? '');

  if (includesOther && otherReason.trim() === '') {
    return helpers.message('Other Reason is required when Other is selected.');
  }
  return value;
}, 'Other Reason validation');

module.exports = {
  createArtWorkSchema,
  updateArtWorkSchema,
  batchSchema,
  sendForApprovalSchema,
  correctionInformationSchema,
  cancelApprovalSchema,
};
