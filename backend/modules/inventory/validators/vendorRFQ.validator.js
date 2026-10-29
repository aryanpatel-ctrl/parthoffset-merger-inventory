const { Joi } = require('../../../validators');
const { notAfterToday, endOfToday } = require('../../../core/utils/businessDate'); // today = company time zone, not UTC
const { RFQ_STATUS, QUOTE_STATUS } = require('../../../config/constants');
const { PAYMENT_TERM_VALUES } = require('../services/enums');

// Supplier entry schema for RFQ
const supplierEntrySchema = Joi.object({
  supplier: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .required()
    .messages({
      'string.pattern.base': 'Supplier must be a valid ObjectId',
      'any.required': 'Supplier ID is required',
    }),
  remarks: Joi.string().trim().allow('', null),
});

// RFQ item schema
const rfqItemSchema = Joi.object({
  itemType: Joi.string()
    .valid('paper', 'ink', 'films', 'packing', 'other')
    .default('other'),
  item: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, '')
    .messages({
      'string.pattern.base': 'Item must be a valid ObjectId',
    }),
  itemModel: Joi.string().valid('Paper', 'InkAndChemical', null).allow(null),
  mrItemIndex: Joi.number().integer().min(0).allow(null),
  // MR line id this line requests (preferred over mrItemIndex; filled in by the server when left out)
  mrItemId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).allow(null).empty(''),
  // One combined line for several MRs (#9): the MR lines it serves and how much each (quantities add up to the line)
  sources: Joi.array().items(Joi.object({
    materialRequisition: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).required(),
    mrItemId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).allow(null).empty(''),
    mrItemIndex: Joi.number().integer().min(0).allow(null),
    quantity: Joi.number().positive().required(),
  })).max(50),
  itemName: Joi.string().trim().required().messages({
    'any.required': 'Item name is required',
    'string.empty': 'Item name cannot be empty',
  }),
  itemCode: Joi.string().trim().allow('', null),
  specification: Joi.string().trim().allow('', null),
  hsnCode: Joi.string().trim().allow('', null),
  conversionFactor: Joi.number().positive().allow(null),
  stockUom: Joi.string().trim().allow('', null),
  description: Joi.string().trim().allow('', null),
  // Structured specification fields (for paper items)
  requestedGsm: Joi.number().min(0).allow(null),
  requestedSizeLength: Joi.string().trim().allow('', null),
  requestedSizeWidth: Joi.string().trim().allow('', null),
  quantity: Joi.number().positive().required().messages({
    'number.positive': 'Quantity must be positive',
    'any.required': 'Quantity is required',
  }),
  unit: Joi.string().trim().required().messages({
    'any.required': 'Unit is required',
    'string.empty': 'Unit cannot be empty',
  }),
  deliveryLocation: Joi.string().trim().allow('', null),
  remarks: Joi.string().trim().allow('', null),
});

// Create RFQ schema
const createSchema = Joi.object({
  materialRequisition: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, '')
    .messages({
      'string.pattern.base': 'Material requisition must be a valid ObjectId',
    }),
  rfqDate: Joi.date().iso().custom(notAfterToday).default(Date.now).messages({
    'date.max': 'RFQ date cannot be in the future',
  }),
  validUntil: Joi.date().iso().min(Joi.ref('rfqDate')).required().messages({
    'date.min': 'Valid until date must be after RFQ date',
    'any.required': 'Valid until date is required',
  }),
  expectedDeliveryDate: Joi.date().iso().min(Joi.ref('rfqDate')).allow(null),
  // Re-order MR: quotes of the old RFQ to carry into this one ([{ fromQuote }])
  carriedQuotes: Joi.array().items(Joi.object({ fromQuote: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).required() })).max(20),
  suppliers: Joi.array().items(supplierEntrySchema).min(1).unique('supplier').required().messages({
    'array.min': 'At least one supplier is required',
    'array.unique': 'A supplier is listed twice on this RFQ',
    'any.required': 'Suppliers are required',
  }),
  items: Joi.array().items(rfqItemSchema).min(1).required().messages({
    'array.min': 'At least one item is required',
    'any.required': 'Items are required',
  }),
  // Set by us on the RFQ (one for every supplier); the supplier sees it and cannot change it
  paymentTerms: Joi.string().trim().valid(...PAYMENT_TERM_VALUES).allow('', null).messages({ 'any.only': 'Choose payment terms from the list' }),
  deliveryTerms: Joi.string().trim().allow('', null),
  specialInstructions: Joi.string().trim().allow('', null),
  // Days the quotation must stay valid
  quotationValidity: Joi.number().integer().min(1).max(365).allow(null),
  remarks: Joi.string().trim().allow('', null),
});

// Update RFQ schema
const updateSchema = Joi.object({
  validUntil: Joi.date().iso(),
  expectedDeliveryDate: Joi.date().iso().allow(null),
  suppliers: Joi.array().items(supplierEntrySchema).min(1).unique('supplier').messages({
    'array.unique': 'A supplier is listed twice on this RFQ',
  }),
  items: Joi.array().items(rfqItemSchema).min(1),
  paymentTerms: Joi.string().trim().valid(...PAYMENT_TERM_VALUES).allow('', null).messages({ 'any.only': 'Choose payment terms from the list' }),
  deliveryTerms: Joi.string().trim().allow('', null),
  specialInstructions: Joi.string().trim().allow('', null),
  quotationValidity: Joi.number().integer().min(1).max(365).allow(null),
  remarks: Joi.string().trim().allow('', null),
})
  .min(1)
  .messages({
    'object.min': 'At least one field must be provided for update',
  });

// Quote item schema
const quoteItemSchema = Joi.object({
  rfqItemIndex: Joi.number().integer().min(0),
  // RFQ line id this answers (preferred over rfqItemIndex; filled in by the server when left out)
  rfqItemId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).allow(null).empty(''),
  itemType: Joi.string().valid(
    'paper',
    'ink',
    'films',
    'packing',
    'other'
  ),
  itemName: Joi.string().trim().required().messages({
    'any.required': 'Item name is required',
  }),
  itemCode: Joi.string().trim().allow('', null),
  specification: Joi.string().trim().allow('', null),
  hsnCode: Joi.string().trim().allow('', null),
  conversionFactor: Joi.number().positive().allow(null),
  stockUom: Joi.string().trim().allow('', null),
  // Requested specification fields (copied from RFQ for reference)
  requestedGsm: Joi.number().min(0).allow(null),
  requestedSizeLength: Joi.string().trim().allow('', null),
  requestedSizeWidth: Joi.string().trim().allow('', null),
  // Alternate specification fields (if vendor offers different spec)
  hasAlternateSpec: Joi.boolean().default(false),
  offeredGsm: Joi.number().min(0).allow(null),
  offeredSizeLength: Joi.string().trim().allow('', null),
  offeredSizeWidth: Joi.string().trim().allow('', null),
  alternateSpecReason: Joi.string().trim().allow('', null),
  requestedQty: Joi.number().min(0),
  quotedQty: Joi.number().min(0).required().messages({
    'any.required': 'Quoted quantity is required',
  }),
  unit: Joi.string().trim().required().messages({
    'any.required': 'Unit is required',
  }),
  rate: Joi.number().min(0).required().messages({
    'any.required': 'Rate is required',
  }),
  gstPercent: Joi.number().min(0).max(100).default(18),
  deliveryDays: Joi.number().integer().min(0),
  deliveryDate: Joi.date().iso().allow(null),
  isAvailable: Joi.boolean().default(true),
  remarks: Joi.string().trim().allow('', null),
});

// A quotation is valid at most one year ahead (company time), as on the supplier's link and both extension paths
const MAX_QUOTE_VALIDITY_DAYS = 365;
const withinAYear = (value, helpers) => {
  const limit = new Date(endOfToday().getTime() + MAX_QUOTE_VALIDITY_DAYS * 864e5);
  if (value instanceof Date && value.getTime() > limit.getTime()) {
    return helpers.message({ custom: 'Quote valid until can be at most one year from today' });
  }
  return value;
};

// Record quote schema
const recordQuoteSchema = Joi.object({
  supplier: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .required()
    .messages({
      'string.pattern.base': 'Supplier must be a valid ObjectId',
      'any.required': 'Supplier ID is required',
    }),
  supplierRefNumber: Joi.string().trim().allow('', null),
  quoteDate: Joi.date().iso().custom(notAfterToday).default(Date.now),
  validUntil: Joi.date().iso().custom(withinAYear).required().messages({
    'any.required': 'Quote valid until date is required',
  }),
  items: Joi.array().items(quoteItemSchema).min(1).required().messages({
    'array.min': 'At least one item is required',
    'any.required': 'Items are required',
  }),
  freightCharges: Joi.number().min(0).default(0),
  packingCharges: Joi.number().min(0).default(0),
  otherCharges: Joi.number().min(0).default(0),
  paymentTerms: Joi.string().trim().allow('', null),
  deliveryTerms: Joi.string().trim().allow('', null),
  warrantyTerms: Joi.string().trim().allow('', null),
  remarks: Joi.string().trim().allow('', null),
});

// Update quote schema
const updateQuoteSchema = Joi.object({
  // The quote version (its supplier revision number) the screen edited: a newer supplier version is not overwritten
  revision: Joi.number().integer().min(0),
  supplierRefNumber: Joi.string().trim().allow('', null),
  validUntil: Joi.date().iso().custom(withinAYear),
  items: Joi.array().items(quoteItemSchema).min(1),
  freightCharges: Joi.number().min(0),
  packingCharges: Joi.number().min(0),
  otherCharges: Joi.number().min(0),
  paymentTerms: Joi.string().trim().allow('', null),
  deliveryTerms: Joi.string().trim().allow('', null),
  warrantyTerms: Joi.string().trim().allow('', null),
  comparisonNotes: Joi.string().trim().allow('', null),
  remarks: Joi.string().trim().allow('', null),
})
  .min(1)
  .messages({
    'object.min': 'At least one field must be provided for update',
  });

// ID parameter schema
const idParamSchema = Joi.object({
  id: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .required()
    .messages({
      'string.pattern.base': 'Invalid ID format',
      'any.required': 'ID is required',
    }),
});

// Quote ID parameter schema
const quoteIdParamSchema = Joi.object({
  quoteId: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .required()
    .messages({
      'string.pattern.base': 'Invalid Quote ID format',
      'any.required': 'Quote ID is required',
    }),
});

// Quote attachment: /quote/:quoteId/attachments/:attachmentId
const quoteAttachmentParamSchema = Joi.object({
  quoteId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).required().messages({ 'string.pattern.base': 'Invalid Quote ID format' }),
  attachmentId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).required().messages({ 'string.pattern.base': 'Invalid attachment' }),
});

// RFQ + one of its quotations (validity extension)
const rfqQuoteParamSchema = Joi.object({
  id: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).required().messages({ 'string.pattern.base': 'Invalid ID format', 'any.required': 'ID is required' }),
  quoteId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).required().messages({ 'string.pattern.base': 'Invalid Quote ID format', 'any.required': 'Quote ID is required' }),
});

// Supplier ID parameter schema
const supplierIdParamSchema = Joi.object({
  supplierId: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .required()
    .messages({
      'string.pattern.base': 'Invalid Supplier ID format',
      'any.required': 'Supplier ID is required',
    }),
});

// Send to suppliers schema
const sendToSuppliersSchema = Joi.object({
  sendVia: Joi.string().valid('email', 'whatsapp', 'both', 'manual').default('manual'),
});

const objectId = Joi.string().pattern(/^[0-9a-fA-F]{24}$/);

// Supplier entry of an RFQ: /:id/suppliers/:entryId/...
const supplierEntryParamSchema = Joi.object({
  id: objectId.required().messages({ 'string.pattern.base': 'Invalid ID format' }),
  entryId: objectId.required().messages({ 'string.pattern.base': 'Invalid supplier entry' }),
});

const remindSchema = Joi.object({
  // Specific supplier entries; every supplier that has not responded when empty
  entryIds: Joi.array().items(objectId).max(100).default([]),
});

const regenerateLinkSchema = Joi.object({
  sendEmail: Joi.boolean().default(false),
});

const deadlineSchema = Joi.object({
  validUntil: Joi.date().iso().greater('now').required().messages({
    'any.required': 'New deadline is required',
    'date.greater': 'The new deadline must be in the future',
  }),
  reason: Joi.string().trim().max(300).allow('', null),
  notifySuppliers: Joi.boolean().default(true),
});

// Add suppliers to an RFQ that was already sent
const addSuppliersSchema = Joi.object({
  supplierIds: Joi.array().items(objectId.messages({ 'string.pattern.base': 'Invalid supplier' })).min(1).max(20).unique().required().messages({
    'array.min': 'Choose at least one supplier',
    'array.max': 'Add at most 20 suppliers at a time',
    'array.unique': 'A supplier is chosen twice',
    'any.required': 'Choose at least one supplier',
  }),
  sendVia: Joi.string().valid('email', 'whatsapp', 'both', 'manual').default('email'),
  // New deadline (required by the service when the current one has passed)
  validUntil: Joi.date().iso().greater('now').messages({ 'date.greater': 'The new deadline must be in the future' }),
  deadlineReason: Joi.string().trim().max(300).allow('', null),
  notifyExisting: Joi.boolean().default(true),
});

// Withdraw a supplier that has not responded
const withdrawSupplierSchema = Joi.object({
  reason: Joi.string().trim().max(300).allow('', null),
  notifySupplier: Joi.boolean().default(true),
});

// Select quote schema
// Select suppliers. Either one quotation for everything (quoteId: every line it quoted goes to it) or a split
// award (#13): per RFQ line, which quotation gets how much; the total per line may be less than the line
// (the rest stays to buy on the MR) but never more.
const awardSchema = Joi.object({
  rfqItemIndex: Joi.number().integer().min(0).required(),
  quoteId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).required().messages({ 'string.pattern.base': 'Quote ID must be a valid ObjectId' }),
  quantity: Joi.number().positive().required().messages({ 'number.positive': 'Award quantity must be more than 0' }),
});
const selectQuoteSchema = Joi.object({
  quoteId: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .messages({
      'string.pattern.base': 'Quote ID must be a valid ObjectId',
    }),
  awards: Joi.array().items(awardSchema).min(1).max(200),
  selectionReason: Joi.string().trim().allow('', null),
}).or('quoteId', 'awards').messages({ 'object.missing': 'Choose a quotation, or give the award per line' });

// L2 fallback (#22): give the quantity of a cancelled PO to another supplier's quotation on the same RFQ
const reawardSchema = Joi.object({
  // The open quantity comes from a cancelled / short-closed PO, or from a quotation that was never ordered (expired)
  purchaseOrderId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  fromQuoteId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  quoteId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).required().messages({ 'any.required': 'Choose the quotation to award to' }),
  reason: Joi.string().trim().min(5).max(500).required().messages({ 'any.required': 'Give the reason', 'string.min': 'Give the reason (at least 5 characters)', 'string.empty': 'Give the reason' }),
}).or('purchaseOrderId', 'fromQuoteId').messages({ 'object.missing': 'Say which cancelled PO or which quotation the open quantity comes from' });

const reasonText = (what) => Joi.string().trim().min(5).max(500).required().messages({ 'any.required': what, 'string.min': `${what} (at least 5 characters)`, 'string.empty': what });

// Release an open award to a new RFQ (#16, option 3B)
const dropAwardSchema = Joi.object({
  purchaseOrderId: objectId,
  quoteId: objectId,
  reason: reasonText('Give the reason'),
}).or('purchaseOrderId', 'quoteId').messages({ 'object.missing': 'Say which cancelled PO or which quotation the open quantity comes from' });

// Ask the supplier to extend its quotation (#12, option 1)
const removeQuoteSchema = Joi.object({
  reason: Joi.string().trim().min(5).max(500).required().messages({ 'string.min': 'Give the reason for removing the quotation (at least 5 characters).', 'any.required': 'Give the reason for removing the quotation (at least 5 characters).', 'string.empty': 'Give the reason for removing the quotation (at least 5 characters).' }),
});

const requestExtensionSchema = Joi.object({
  reason: Joi.string().trim().max(500).allow('', null),
});

// Record a validity extension the supplier confirmed outside the system
const extendQuoteSchema = Joi.object({
  validUntil: Joi.date().iso().required().messages({ 'any.required': 'Choose the new validity date' }),
  note: reasonText('Say how the supplier confirmed the extension'),
});

// Reopen one supplier's quotation for revision (#12, option 2)
const reopenSupplierSchema = Joi.object({
  until: Joi.date().iso().required().messages({ 'any.required': 'Until when may the supplier revise?' }),
  reason: reasonText('Give the reason for reopening'),
});

// Cancel schema
const cancelSchema = Joi.object({
  reason: Joi.string().trim().allow('', null),
});

// Query schema for listing
const querySchema = Joi.object({
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(10),
  search: Joi.string().trim().allow('', null),
  sort: Joi.string().trim().allow('', null),
  status: Joi.alternatives().try(
    Joi.number().valid(0, 1, 2),
    Joi.string().valid('all', '0', '1', '2')
  ),
  rfqStatus: Joi.string().valid(...Object.values(RFQ_STATUS)),
  supplierId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  fromDate: Joi.date().iso(),
  toDate: Joi.date().iso().min(Joi.ref('fromDate')),
  filter: Joi.string().allow('', null),
});

module.exports = {
  createSchema,
  updateSchema,
  recordQuoteSchema,
  updateQuoteSchema,
  idParamSchema,
  quoteIdParamSchema,
  quoteAttachmentParamSchema,
  supplierIdParamSchema,
  sendToSuppliersSchema,
  supplierEntryParamSchema,
  remindSchema,
  regenerateLinkSchema,
  deadlineSchema,
  addSuppliersSchema,
  withdrawSupplierSchema,
  selectQuoteSchema,
  reawardSchema,
  dropAwardSchema,
  rfqQuoteParamSchema,
  requestExtensionSchema,
  removeQuoteSchema,
  extendQuoteSchema,
  reopenSupplierSchema,
  cancelSchema,
  querySchema,
};
