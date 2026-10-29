const { Joi, patterns } = require('../../../validators');
 
/**
 * Batch schema for order batches
 */
const batchSchema = Joi.object({
  batchName: Joi.string().trim().max(100).allow('', null),
  qty: Joi.number().integer().min(0).allow('', null),
  mfgDate: Joi.date().allow('', null),
  expDate: Joi.date().allow('', null),
  productId: patterns.objectId.allow('', null),
}).unknown(true);
 
/**
 * Colors schema for printing sides
 */
const colorsSchema = Joi.object({
  c: Joi.boolean().default(false),
  m: Joi.boolean().default(false),
  y: Joi.boolean().default(false),
  k: Joi.boolean().default(false),
  pantone: Joi.boolean().default(false),
}).unknown(true);
 
/**
 * Printing side schema (front/back)
 */
const printingSideSchema = Joi.object({
  colors: colorsSchema.allow(null).default({}),
  pantoneInkCodes: Joi.array().items(patterns.objectId.allow('', null)).default([]),
}).unknown(true);
 
/**
 * Create SalesOrderBooking validation schema
 */
const createSalesOrderBookingSchema = Joi.object({
  // Order references
  orderNo: Joi.string().trim().max(50).allow('', null),
  orderReceivedId: patterns.objectId.allow(null),
 
  // Date fields
  date: Joi.date().allow('',null),
  poDate: Joi.date().allow('',null),
 
  // References
  orderMode: patterns.objectId.allow(null),
  client: patterns.objectId.allow(null),
  product: patterns.objectId.allow(null),
  products: Joi.array().items(patterns.objectId).default([]),
  category: patterns.objectId.allow(null),
  paperType: patterns.objectId.allow(null),
 
  // Order details
  poNo: Joi.string().trim().max(100).allow('', null),
  gsm: Joi.number().min(0).allow(null),
  totalQuantity: Joi.number().integer().min(0).allow(null),
  rate: Joi.alternatives().try(Joi.number().min(0), Joi.string().allow('', null)).allow(null),
  sizeInMm: Joi.string().trim().max(100).pattern(/^[0-9]+(\.[0-9]+)?(\s*[xX]\s*[0-9]+(\.[0-9]+)?)*$/).allow('', null).messages({
    'string.pattern.base': 'Size must be in a valid format (e.g., 10x20 or 10x20x30)',
  }),
  type: Joi.string().trim().max(100).allow('', null),
  boxStyle: Joi.string().valid('RTI', 'Auto Lock Bottom', 'Crash Lock Bottom', 'Universal', 'Mailer Box', 'Other', '').allow('', null),
  processSide: Joi.string().valid('front', 'back', 'both', '').allow('', null),
 
  // Artwork
  artWork: Joi.string().trim().max(200).allow('', null),
  referenceId: Joi.string().trim().max(100).allow('', null),
  artWorkNumber: Joi.string().trim().max(20).allow('', null),
 
  // Printing - Front Side
  printingFrontSide: printingSideSchema.default({}),
  frontCoating: Joi.array().items(patterns.objectId).default([]),
  frontLamination: Joi.array().items(Joi.string().trim().max(100)).default([]),
  foilsFrontSide: Joi.string().trim().max(100).allow('', null),
  spotUvFrontSide: Joi.string().trim().max(100).allow('', null),
  frontPages: Joi.string().trim().max(15).pattern(/^[a-zA-Z0-9]*$/).allow('', null)
    .messages({
      'string.pattern.base': 'Front Pages must be alphanumeric',
      'string.max': 'Front Pages cannot exceed 15 characters',
    }),
  foilsFrontSideDetails: Joi.array().items(Joi.string().trim().max(100)).default([]),
 
  // Printing - Back Side
  printingBackSide: printingSideSchema.default({}),
  backCoating: Joi.array().items(patterns.objectId).default([]),
  backLamination: Joi.array().items(Joi.string().trim().max(100)).default([]),
  foilsBackSide: Joi.string().trim().max(100).allow('', null),
  spotUvBackSide: Joi.string().trim().max(100).allow('', null),
  backPages: Joi.string().trim().max(15).pattern(/^[a-zA-Z0-9]*$/).allow('', null)
    .messages({
      'string.pattern.base': 'Back Pages must be alphanumeric',
      'string.max': 'Back Pages cannot exceed 15 characters',
    }),
  foilsBackSideDetails: Joi.array().items(Joi.string().trim().max(100)).default([]),
 
  // Finishing
  dieCut: Joi.string().trim().max(100).allow('', null),
  emboss: Joi.string().trim().max(200).allow('', null),
  dieCutEmboss: Joi.string().valid('yes', 'no', '').allow('', null),
  cutting: Joi.string().trim().max(100).allow('', null),
  folding: Joi.string().trim().max(100).allow('', null),
  binding: Joi.string().trim().max(100).allow('', null),
  pesting: Joi.string().trim().max(100).allow('', null),
  backToBackPesting: Joi.string().trim().max(100).allow('', null),
  windowPesting: Joi.string().trim().max(100).allow('', null),
 
  // Delivery info
  deliveryAt: Joi.string().trim().max(200).allow('', null),
  deliveryAtAddress: Joi.string().trim().max(500).allow('', null),
 
  // Consignee info
  consigneeName: Joi.string().trim().max(200).allow('', null),
  consigneeAddress: Joi.string().trim().max(500).allow('', null),
  consigneeGst: Joi.string().trim().max(20).allow('', null),
 
  // Other fields
  extraNotes: Joi.string().trim().max(1000).allow('', null),
  comment: Joi.string().trim().max(1000).allow('', null),
  isBatchRequired: Joi.string().trim().allow('', null),
  batches: Joi.array().items(batchSchema).default([]),
 
  // Emboss details (for emboss entry creation)
  embossFoilsDetails: Joi.string().trim().max(500).allow('', null),
 
  // Status
  salesOrderBookingStatus: Joi.string().valid('pending', 'complete').allow('', null),
  status: patterns.status.default(1),
}).unknown(true);
 
/**
 * Update SalesOrderBooking validation schema
 */
const updateSalesOrderBookingSchema = Joi.object({
  // Date fields
  date: Joi.date().allow('',null),
  poDate: Joi.date().allow('',null),
 
  // References
  orderMode: patterns.objectId.allow(null),
  client: patterns.objectId.allow(null),
  product: patterns.objectId.allow(null),
  products: Joi.array().items(patterns.objectId).allow(null),
  category: patterns.objectId.allow(null),
  paperType: patterns.objectId.allow(null),
 
  // Order details
  poNo: Joi.string().trim().max(100).allow('', null),
  gsm: Joi.number().min(0).allow(null),
  totalQuantity: Joi.number().integer().min(0).allow(null),
  rate: Joi.alternatives().try(Joi.number().min(0), Joi.string().allow('', null)).allow(null),
  sizeInMm: Joi.string().trim().max(100).pattern(/^[0-9]+(\.[0-9]+)?(\s*[xX]\s*[0-9]+(\.[0-9]+)?)*$/).allow('', null).messages({
    'string.pattern.base': 'Size must be in a valid format (e.g., 10x20 or 10x20x30)',
  }),
  type: Joi.string().trim().max(100).allow('', null),
  boxStyle: Joi.string().valid('RTI', 'Auto Lock Bottom', 'Crash Lock Bottom', 'Universal', 'Mailer Box', 'Other', '').allow('', null),
  processSide: Joi.string().valid('front', 'back', 'both', '').allow('', null),
 
  // Artwork
  artWork: Joi.string().trim().max(200).allow('', null),
  referenceId: Joi.string().trim().max(100).allow('', null),
  artWorkNumber: Joi.string().trim().max(20).allow('', null),
 
  // Printing - Front Side
  printingFrontSide: printingSideSchema.allow(null),
  frontCoating: Joi.array().items(patterns.objectId).allow(null),
  frontLamination: Joi.array().items(Joi.string().trim().max(100)).allow(null),
  foilsFrontSide: Joi.string().trim().max(100).allow('', null),
  spotUvFrontSide: Joi.string().trim().max(100).allow('', null),
  frontPages: Joi.string().trim().max(15).pattern(/^[a-zA-Z0-9]*$/).allow('', null),
  foilsFrontSideDetails: Joi.array().items(Joi.string().trim().max(100)).allow(null),
 
  // Printing - Back Side
  printingBackSide: printingSideSchema.allow(null),
  backCoating: Joi.array().items(patterns.objectId).allow(null),
  backLamination: Joi.array().items(Joi.string().trim().max(100)).allow(null),
  foilsBackSide: Joi.string().trim().max(100).allow('', null),
  spotUvBackSide: Joi.string().trim().max(100).allow('', null),
  backPages: Joi.string().trim().max(15).pattern(/^[a-zA-Z0-9]*$/).allow('', null),
  foilsBackSideDetails: Joi.array().items(Joi.string().trim().max(100)).allow(null),
 
  // Finishing
  dieCut: Joi.string().trim().max(100).allow('', null),
  emboss: Joi.string().trim().max(200).allow('', null),
  dieCutEmboss: Joi.string().valid('yes', 'no', '').allow('', null),
  cutting: Joi.string().trim().max(100).allow('', null),
  folding: Joi.string().trim().max(100).allow('', null),
  binding: Joi.string().trim().max(100).allow('', null),
  pesting: Joi.string().trim().max(100).allow('', null),
  backToBackPesting: Joi.string().trim().max(100).allow('', null),
  windowPesting: Joi.string().trim().max(100).allow('', null),
 
  // Delivery info
  deliveryAt: Joi.string().trim().max(200).allow('', null),
  deliveryAtAddress: Joi.string().trim().max(500).allow('', null),
 
  // Consignee info
  consigneeName: Joi.string().trim().max(200).allow('', null),
  consigneeAddress: Joi.string().trim().max(500).allow('', null),
  consigneeGst: Joi.string().trim().max(20).allow('', null),
 
  // Other fields
  extraNotes: Joi.string().trim().max(1000).allow('', null),
  comment: Joi.string().trim().max(1000).allow('', null),
  isBatchRequired: Joi.string().trim().allow('', null),
  batches: Joi.array().items(batchSchema).allow(null),
 
  // Status transitions
  salesOrderBookingStatus: Joi.string().valid('pending', 'complete').allow('', null),
  status: patterns.status,
}).unknown(true);
 
module.exports = {
  createSalesOrderBookingSchema,
  updateSalesOrderBookingSchema,
  batchSchema,
  printingSideSchema,
};
 