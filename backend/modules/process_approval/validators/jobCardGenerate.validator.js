

const { Joi, patterns } = require('../../../validators');

// Job Card Status enum
const JOB_CARD_STATUS = ['pending', 'stock_available', 'stock_shortfall', 'complete'];

// Shortfall Item Schema
const shortfallItemSchema = Joi.object({
  itemType: Joi.string()
    .valid('paper', 'ink', 'films', 'packing', 'other')
    .allow('', null),
  item: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, '')
    .messages({
      'string.pattern.base': 'Item must be a valid ObjectId',
    }),
  itemModel: Joi.string()
    .valid('Paper', 'InkAndChemical')
    .allow(null, ''),
  itemName: Joi.string().trim().allow('', null),
  required: Joi.number().min(0).allow(null, ''),
  available: Joi.number().min(0).allow(null, ''),
  shortfall: Joi.number().allow(null, ''),
  unit: Joi.string().trim().allow('', null),
});

// ArtWork Batch Schema
const artWorkBatchSchema = Joi.object({
  batchName: Joi.string().allow('', null),
  orderQty: Joi.number().allow('', null),
  productionQty: Joi.number().allow('', null),
  pendingQty: Joi.number().allow('', null),
  completedProductionQty: Joi.number().allow('', null).default(0),
  ups: Joi.number().allow(null),
});

// Printing Side Schema (CMYK + Pantone)
const printingSideSchema = Joi.object({
  colors: Joi.object({
    c: Joi.boolean().default(false),
    m: Joi.boolean().default(false),
    y: Joi.boolean().default(false),
    k: Joi.boolean().default(false),
    pantone: Joi.boolean().default(false),
  }),
  pantoneInkCodes: Joi.array().items(patterns.objectId).default([]),
});

// ArtWork Details Schema
const artWorkDetailsSchema = Joi.object({
  productId: patterns.objectId,
  sobNo: Joi.string().allow('', null),
  artWorkNo: Joi.string().allow('', null),
  clientName: Joi.string().allow('', null),
  poNo: Joi.string().allow('', null),
  productName: Joi.string().allow('', null),
  paper: Joi.string().allow('', null),
  gsm: Joi.number().allow('', null),
  ups: Joi.number().allow('', null),
  orderQuantity: Joi.number().allow('', null),
  productionQty: Joi.number().allow('', null),
  pendingQty: Joi.number().allow('', null),
  completedProductionQty: Joi.number().allow('', null).default(0),
  artWorkBatches: Joi.array().items(artWorkBatchSchema).default([]),
  printingFrontSide: Joi.object().allow(null),
  frontPantoneInkCode: Joi.array().items(patterns.objectId).default([]),
  printingBackSide: Joi.object().allow(null),
  backPantoneInkCode: Joi.array().items(patterns.objectId).default([]),
  frontCoating: Joi.array().items(patterns.objectId).default([]),
  backCoating: Joi.array().items(patterns.objectId).default([]),
  frontUv: Joi.string().allow('', null),
  backUv: Joi.string().allow('', null),
  frontFoils: Joi.string().allow('', null),
  frontFoilsDetails: Joi.array().items(Joi.string().allow('', null)).default([]),
  backFoils: Joi.string().allow('', null),
  backFoilsDetails: Joi.array().items(Joi.string().allow('', null)).default([]),
  emboss: Joi.string().allow('', null),
  dieCut: Joi.string().allow('', null),
  dieCutEmboss: Joi.string().allow('', null),
  frontLamination: Joi.array().items(Joi.string().allow('', null)).default([]),
  backLamination: Joi.array().items(Joi.string().allow('', null)).default([]),
  cutting: Joi.string().allow('', null),
  folding: Joi.string().allow('', null),
  binding: Joi.string().allow('', null),
  markAsFinalRevision: Joi.boolean().default(false),
  artWorkStatus: Joi.string().allow('', null),
  sendForApprovalStatus: Joi.string().allow('', null),
  pesting: Joi.string().allow('', null),
  backToBackPesting: Joi.string().allow('', null),
  windowPesting: Joi.string().allow('', null),
  nvz: Joi.array().items(Joi.string()).allow(null).default([]),
  otherNvz: Joi.string().allow('', null),
});

// Product Information Schema
const productInformationSchema = Joi.object({
  product: Joi.string().allow('', null),
  ups: Joi.alternatives().try(Joi.string(), Joi.number()).allow('', null),
  orderQty: Joi.number().allow('', null),
  artwork: Joi.string().allow('', null),
  soNumber: Joi.string().allow('', null),
});

// Create Schema
const createJobCardGenerateSchema = Joi.object({
  jobCardNo: patterns.objectId,
  artWorkDetails: Joi.array().items(artWorkDetailsSchema).default([]),
  category: patterns.objectId,
  date: Joi.date().allow('', null),
  paperType: patterns.objectId,
  gsm: Joi.number().allow('', null),
  quality: Joi.string().allow('', null),
  mill: Joi.string().allow('', null),
  sheetSize: Joi.string().max(20).allow('', null),
  jobSheetQuantity: Joi.number().allow('', null),
  wastage: Joi.number().allow('', null),
  jobSize: Joi.string().allow('', null),
  totalSheet: Joi.number().allow('', null),
  paperCut: Joi.number().allow('', null),
  trimWaste: Joi.string().max(20).allow('', null),
  sheetQuantity: Joi.number().allow('', null),
  paperSheetQty: Joi.number().required().messages({
    'any.required': 'Paper Sheet Qty is required',
    'number.base': 'Paper Sheet Qty must be a number'
  }),
  totalJobSheetQty: Joi.number().allow('', null),
  printingFrontSide: printingSideSchema.allow(null),
  printingBackSide: printingSideSchema.allow(null),
  frontColours: Joi.number().allow('', null),
  backColours: Joi.number().allow('', null),
  frontPlates: Joi.number().allow('', null),
  backPlates: Joi.number().allow('', null),
  frontCoating: Joi.array().items(patterns.objectId).default([]),
  backCoating: Joi.array().items(patterns.objectId).default([]),
  frontLamination: Joi.string().allow('', null),
  backLamination: Joi.string().allow('', null),
  frontFoils: Joi.string().allow('', null),
  backFoils: Joi.string().allow('', null),
  frontUv: Joi.string().allow('', null),
  backUv: Joi.string().allow('', null),
  emboss: Joi.string().allow('', null),
  dieCut: Joi.string().allow('', null),
  dieCutEmboss: Joi.string().allow('', null),
  nvz: Joi.string().allow('', null),
  pesting: Joi.string().allow('', null),
  backToBackPesting: Joi.string().allow('', null),
  windowPesting: Joi.string().allow('', null),
  processDetails: Joi.string().allow('', null),
  // A new Job Card always starts as pending; stock verification and completion are actions
  // (PUT /:id/verify-stock, /:id/auto-verify-stock, /:id/complete). Verification fields are stripped.
  jobCardStatus: Joi.string().valid('pending').default('pending').messages({
    'any.only': 'A new Job Card starts as Pending. Verify stock / complete it after saving.',
  }),
  stockRemarks: Joi.string().max(500).allow('', null),
  productInformation: Joi.array().items(productInformationSchema).default([]),
  extraNotes: Joi.string().max(500).allow('', null),
  poDate: Joi.date().allow('', null),
  // Active / inactive (3 = cancelled is set by a cancel, 2 = deleted only by DELETE /:id)
  status: Joi.number().valid(0, 1).default(1),
});

// Update Schema
const updateJobCardGenerateSchema = Joi.object({
  jobCardNo: patterns.objectId,
  artWorkDetails: Joi.array().items(artWorkDetailsSchema),
  category: patterns.objectId,
  date: Joi.date().allow('', null),
  paperType: patterns.objectId,
  gsm: Joi.number().allow('', null),
  quality: Joi.string().allow('', null),
  mill: Joi.string().allow('', null),
  sheetSize: Joi.string().max(20).allow('', null),
  jobSheetQuantity: Joi.number().allow('', null),
  wastage: Joi.number().allow('', null),
  jobSize: Joi.string().allow('', null),
  totalSheet: Joi.number().allow('', null),
  paperCut: Joi.number().allow('', null),
  trimWaste: Joi.string().max(20).allow('', null),
  sheetQuantity: Joi.number().allow('', null),
  paperSheetQty: Joi.number().messages({
    'number.base': 'Paper Sheet Qty must be a number'
  }),
  totalJobSheetQty: Joi.number().allow('', null),
  printingFrontSide: printingSideSchema.allow(null),
  printingBackSide: printingSideSchema.allow(null),
  frontColours: Joi.number().allow('', null),
  backColours: Joi.number().allow('', null),
  frontPlates: Joi.number().allow('', null),
  backPlates: Joi.number().allow('', null),
  frontCoating: Joi.array().items(patterns.objectId),
  backCoating: Joi.array().items(patterns.objectId),
  frontLamination: Joi.string().allow('', null),
  backLamination: Joi.string().allow('', null),
  frontFoils: Joi.string().allow('', null),
  backFoils: Joi.string().allow('', null),
  frontUv: Joi.string().allow('', null),
  backUv: Joi.string().allow('', null),
  emboss: Joi.string().allow('', null),
  dieCut: Joi.string().allow('', null),
  dieCutEmboss: Joi.string().allow('', null),
  nvz: Joi.string().allow('', null),
  pesting: Joi.string().allow('', null),
  backToBackPesting: Joi.string().allow('', null),
  windowPesting: Joi.string().allow('', null),
  processDetails: Joi.string().allow('', null),
  // jobCardStatus / shortfallItems are never saved as plain fields: a changed Job Card Status picked on the
  // edit form is applied by the service through verify stock / complete (stockVerifiedBy/At are stripped,
  // the server stamps them). The actions themselves: PUT /:id/verify-stock, /:id/auto-verify-stock, /:id/complete
  jobCardStatus: Joi.string().valid(...JOB_CARD_STATUS),
  shortfallItems: Joi.array().items(shortfallItemSchema),
  stockRemarks: Joi.string().max(500).allow('', null),
  productInformation: Joi.array().items(productInformationSchema),
  extraNotes: Joi.string().max(500).allow('', null),
  poDate: Joi.date().allow('', null),
  // 0 / 1 = inactive / active, 3 = cancel (with cancelReason); deleting is DELETE /:id
  status: Joi.number().valid(0, 1, 3),
}).min(1);

// Verify Stock Schema (for Store Manager action)
const verifyStockSchema = Joi.object({
  jobCardStatus: Joi.string()
    .valid('stock_available', 'stock_shortfall')
    .required()
    .messages({
      'any.only': 'Status must be either stock_available or stock_shortfall',
      'any.required': 'Job card status is required',
    }),
  stockRemarks: Joi.string().max(500).allow('', null),
  shortfallItems: Joi.array().items(shortfallItemSchema).when('jobCardStatus', {
    is: 'stock_shortfall',
    then: Joi.array().min(1).required().messages({
      'array.min': 'At least one shortfall item is required when status is stock_shortfall',
      'any.required': 'Shortfall items are required when status is stock_shortfall',
    }),
    otherwise: Joi.array().default([]),
  }),
});

// Auto-verify: optionally the material requirement rows from the form (otherwise the saved ones are checked)
const autoVerifyStockSchema = Joi.object({
  shortfallItems: Joi.array().items(shortfallItemSchema),
});

module.exports = {
  autoVerifyStockSchema,
  createJobCardGenerateSchema,
  updateJobCardGenerateSchema,
  verifyStockSchema,
  artWorkDetailsSchema,
  artWorkBatchSchema,
  shortfallItemSchema,
  JOB_CARD_STATUS,
};
