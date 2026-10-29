const { Joi } = require('../../../validators');
const { SUPPLEMENTARY_REASONS } = require('../services/enums');
const { URGENCY_LEVEL, MR_STATUS } = require('../../../config/constants');

// Limits of an MR (the same on create, edit and a resubmitted line)
const MAX_QTY = 10000000;
const MAX_LINES = 500;
const MAX_TEXT = 2000;
const OBJECT_ID = /^[0-9a-fA-F]{24}$/;

/** A line quantity: above 0 (also once rounded to 6 decimals, the precision quantities are kept in), at most 1,00,00,000 */
const quantitySchema = Joi.number().positive().max(MAX_QTY)
  .custom((value, helpers) => (Math.round(value * 1e6) > 0 ? value : helpers.error('number.positive')))
  .messages({
    'number.base': 'Quantity must be a number',
    'number.positive': 'Quantity must be a positive number',
    'number.max': `Quantity cannot be more than ${MAX_QTY.toLocaleString('en-IN')}`,
    'number.infinity': 'Quantity must be a number',
    'number.unsafe': `Quantity cannot be more than ${MAX_QTY.toLocaleString('en-IN')}`,
  });

/** "YYYY-MM-DD" in India time */
const istDay = (date) => new Date(date.getTime() + 5.5 * 36e5).toISOString().slice(0, 10);
/**
 * A real calendar date (strict ISO: "2027-02-31" is refused, not rolled over to 3 March), as a Date.
 * notPast: not before today (India date).
 */
const strictDate = ({ notPast = false } = {}) => Joi.any().custom((value, helpers) => {
  const raw = value instanceof Date ? value.toISOString() : value;
  if (typeof raw !== 'string') return helpers.error('date.base');
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(raw.trim());
  if (!m) return helpers.error('date.format');
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const day = new Date(Date.UTC(y, mo - 1, d));
  if (day.getUTCFullYear() !== y || day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d) return helpers.error('date.format');
  if (m[4] !== undefined && (Number(m[4]) > 23 || Number(m[5]) > 59 || Number(m[6] || 0) > 59)) return helpers.error('date.format');
  const date = new Date(raw.trim());
  if (Number.isNaN(date.getTime())) return helpers.error('date.format');
  if (notPast && istDay(date) < istDay(new Date())) return helpers.error('date.min');
  return date;
}).messages({
  'date.base': 'Required date must be a date',
  'date.format': 'Required date must be a real date (YYYY-MM-DD)',
  'date.min': 'Required date cannot be before today',
});
const text = (max = MAX_TEXT) => Joi.string().trim().max(max).allow('', null);

// Common item schema
const itemSchema = Joi.object({
  // Line id when editing an existing line (RFQ / PO lines link to it; kept when the line stays the same)
  _id: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).allow(null).empty(''),
  itemType: Joi.string()
    .valid('paper', 'ink', 'films', 'packing', 'other')
    .required()
    .messages({
      'any.only': 'Item type must be one of: paper, ink, films, packing, other',
      'any.required': 'Item type is required',
    }),
  item: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, '')
    .messages({
      'string.pattern.base': 'Item must be a valid ObjectId',
    }),
  itemModel: Joi.string()
    .valid('Paper', 'InkAndChemical')
    .when('item', {
      is: Joi.exist().not(null, ''),
      then: Joi.required(),
      otherwise: Joi.optional(),
    }),
  itemCode: Joi.string().trim().allow('', null),
  itemName: Joi.string().trim().max(500).required().messages({
    'any.required': 'Item name is required',
    'string.empty': 'Item name cannot be empty',
  }),
  specification: text(),
  hsnCode: Joi.string().trim().allow('', null),
  conversionFactor: Joi.number().positive().allow(null),
  stockUom: Joi.string().trim().allow('', null),
  // Paper-specific fields
  size: Joi.string().trim().allow('', null), // L×W format (legacy)
  length: Joi.alternatives().try(
    Joi.string().trim(),
    Joi.number()
  ).allow('', null), // Paper length
  width: Joi.alternatives().try(
    Joi.string().trim(),
    Joi.number()
  ).allow('', null), // Paper width
  gsm: Joi.alternatives().try(
    Joi.number().positive(),
    Joi.string().trim()
  ).allow(null, ''),
  paperType: Joi.string().trim().allow('', null),
  finish: Joi.string().trim().allow('', null),
  color: Joi.string().trim().allow('', null),
  colour: Joi.string().trim().allow('', null), // British spelling variant
  packing: Joi.string().trim().allow('', null), // Packing info
  noOfColours: Joi.string().trim().allow('', null), // 4C, 1C, 2C, etc.
  availableStock: Joi.number().min(0).default(0),
  quantity: quantitySchema.required().messages({
    'any.required': 'Quantity is required',
  }),
  unit: Joi.string().trim().max(50).required().messages({
    'any.required': 'Unit is required',
    'string.empty': 'Unit cannot be empty',
  }),
  remarks: text(),
  // Additional fields for other item types
  plateType: Joi.string().trim().allow('', null), // For plates
  filmType: Joi.string().trim().allow('', null), // For films
  description: text(), // For others
});

// Why an advance purchase (no job yet) is needed
const purposeSchema = Joi.object({
  category: Joi.string().valid('price_increase', 'bulk_discount', 'safety_stock', 'long_lead_time', 'reorder_level', 'other').required()
    .messages({ 'any.required': 'Choose why this material is bought in advance', 'any.only': 'Choose why this material is bought in advance' }),
  text: Joi.string().trim().max(500).allow('', null),
});

// Create MR schema
const createSchema = Joi.object({
  // What the MR is for: its Job Card, or an advance purchase. A Sales Order before its Job Card is accepted here
  // only so the service can refuse it with a clear message (material is requested from the Job Card).
  origin: Joi.string().valid('job_card', 'sales_order', 'advance_purchase'),
  salesOrder: Joi.string().allow(null, ''),
  purpose: purposeSchema,
  jobCard: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, '')
    .messages({
      'string.pattern.base': 'Job Card must be a valid ObjectId',
    }),
  department: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, '')
    .messages({
      'string.pattern.base': 'Department must be a valid ObjectId',
    }),
  requestingDepartment: Joi.alternatives().try(
    // 'Production' = MRs raised automatically from a Job Card
    Joi.string().valid('pre-press', 'printing', 'post-press', 'packing', 'production', 'store', 'other').insensitive(),
    Joi.string().pattern(/^[0-9a-fA-F]{24}$/)
  ).allow(null, ''),
  customerName: Joi.string().trim().allow('', null),
  requiredDate: strictDate({ notPast: true }).required().messages({
    'any.required': 'Required date is required',
  }),
  urgencyLevel: Joi.string()
    .valid(...Object.values(URGENCY_LEVEL))
    .default(URGENCY_LEVEL.NORMAL),
  items: Joi.array().items(itemSchema).min(1).max(MAX_LINES).required().messages({
    'array.min': 'At least one item is required',
    'array.max': `An MR can have at most ${MAX_LINES} items; split it into more MRs`,
    'any.required': 'Items are required',
  }),
  remarks: text(),
  // Supplementary MR (a Job Card that already has its main MR): reason required
  mrType: Joi.string().valid('main', 'supplementary').default('main'),
  supplementaryReason: Joi.when('mrType', {
    is: 'supplementary',
    then: Joi.object({
      category: Joi.string().valid(...SUPPLEMENTARY_REASONS.map((r) => r.value)).required().messages({ 'any.required': 'Choose why this extra material is needed', 'any.only': 'Choose why this extra material is needed' }),
      text: Joi.string().trim().min(5).max(500).required().messages({ 'any.required': 'Describe why this extra material is needed', 'string.min': 'Describe why this extra material is needed (at least 5 characters)', 'string.empty': 'Describe why this extra material is needed' }),
    }).required().messages({ 'any.required': 'A supplementary MR needs a reason' }),
    otherwise: Joi.any().strip(),
  }),
});

// Update MR schema (more flexible)
const updateSchema = Joi.object({
  jobCard: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, ''),
  department: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, ''),
  requestingDepartment: Joi.alternatives().try(
    // 'Production' = MRs raised automatically from a Job Card
    Joi.string().valid('pre-press', 'printing', 'post-press', 'packing', 'production', 'store', 'other').insensitive(),
    Joi.string().pattern(/^[0-9a-fA-F]{24}$/)
  ).allow(null, ''),
  customerName: Joi.string().trim().allow('', null),
  // A changed date may not be before today (checked by the service: an unchanged older date is kept as it is)
  requiredDate: strictDate(),
  urgencyLevel: Joi.string().valid(...Object.values(URGENCY_LEVEL)),
  items: Joi.array().items(itemSchema).min(1).max(MAX_LINES).messages({
    'array.max': `An MR can have at most ${MAX_LINES} items; split it into more MRs`,
  }),
  remarks: text(),
  // The purpose of an advance purchase can be corrected while it is a draft
  purpose: purposeSchema,
  // The reason of a supplementary MR can be corrected while it is a draft (its type cannot change)
  supplementaryReason: Joi.object({
    category: Joi.string().valid(...SUPPLEMENTARY_REASONS.map((r) => r.value)).required(),
    text: Joi.string().trim().min(5).max(500).required(),
  }),
}).min(1).messages({
  'object.min': 'At least one field must be provided for update',
});

// Close an approved MR (remaining quantity no longer needed)
const closeSchema = Joi.object({
  reason: Joi.string().trim().min(5).max(500).required().messages({
    'any.required': 'Give the reason for closing',
    'string.min': 'Give the reason for closing (at least 5 characters)',
    'string.empty': 'Give the reason for closing',
  }),
});

// Accept a substitute for part of an approved MR line (other GSM / brand / size)
const substituteSchema = Joi.object({
  lineId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).required().messages({ 'any.required': 'Choose the MR line' }),
  quantity: Joi.number().positive().max(MAX_QTY).required().messages({
    'number.positive': 'Enter the quantity to take as the substitute',
    'any.required': 'Enter the quantity to take as the substitute',
  }),
  reason: Joi.string().trim().min(5).max(500).required().messages({
    'any.required': 'Give the reason for the substitute',
    'string.min': 'Give the reason for the substitute (at least 5 characters)',
    'string.empty': 'Give the reason for the substitute',
  }),
  // The material taken instead: same item type and unit as the line
  substitute: Joi.object({
    item: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).allow(null, ''),
    itemModel: Joi.string().valid('Paper', 'InkAndChemical').allow(null, ''),
    itemCode: Joi.string().trim().allow('', null),
    itemName: Joi.string().trim().min(2).max(200).required().messages({ 'any.required': 'Name the substitute item' }),
    specification: Joi.string().trim().allow('', null),
    gsm: Joi.alternatives().try(Joi.number().positive(), Joi.string().trim()).allow(null, ''),
    length: Joi.alternatives().try(Joi.string().trim(), Joi.number()).allow('', null),
    width: Joi.alternatives().try(Joi.string().trim(), Joi.number()).allow('', null),
    size: Joi.string().trim().allow('', null),
  }).required(),
});

// Production sign-off on a substitute line
const signOffSchema = Joi.object({
  lineId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).required().messages({ 'any.required': 'Choose the substitute line' }),
  approve: Joi.boolean().required().messages({ 'any.required': 'Approve or refuse?' }),
  note: Joi.string().trim().max(500).allow('', null),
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

// Job card ID parameter schema
const jobCardIdParamSchema = Joi.object({
  jobCardId: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .required()
    .messages({
      'string.pattern.base': 'Invalid Job Card ID format',
      'any.required': 'Job Card ID is required',
    }),
});

// Rejection schema
const approveSchema = Joi.object({
  comment: Joi.string().trim().min(3).required().messages({
    'string.min': 'Approval comment must be at least 3 characters',
    'any.required': 'Approval comment is required',
    'string.empty': 'Approval comment cannot be empty',
  }),
  // The review step the approver's page loaded: a hold / rejection by someone else since then refuses the decision
  reviewVersion: Joi.number().integer().min(0).allow(null),
});

// Per-line review: a decision for each line (approve, possibly for less; reject; hold)
const reviewLinesSchema = Joi.object({
  comment: Joi.string().trim().allow('').max(1000),
  // The MR's review version the page decided on (reviewHistory.length when loaded): someone else's review step since
  // refuses the decision instead of overwriting it
  reviewVersion: Joi.number().integer().min(0).allow(null),
  lines: Joi.array().min(1).max(2000).required().items(Joi.object({
    lineId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).required().messages({ 'string.pattern.base': 'Line id must be a valid ObjectId' }),
    decision: Joi.string().valid('approved', 'rejected', 'hold').required().messages({ 'any.only': 'Decision must be approve, reject or hold' }),
    approvedQty: Joi.number().positive().allow(null, ''),
    reason: Joi.string().trim().allow('').max(500),
  })),
});

// Edit decisions (Review, an approved MR): the lines whose decision changed (the same shape as a review)
const editDecisionsSchema = Joi.object({
  reviewVersion: Joi.number().integer().min(0).allow(null),
  lines: Joi.array().min(1).max(2000).required().items(Joi.object({
    lineId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).required().messages({ 'string.pattern.base': 'Line id must be a valid ObjectId' }),
    decision: Joi.string().valid('approved', 'rejected', 'hold').required().messages({ 'any.only': 'Decision must be approve, reject or hold' }),
    approvedQty: Joi.number().positive().allow(null, ''),
    reason: Joi.string().trim().allow('').max(500),
  })),
});

// Rejected items on an approved MR (the requester): resubmit a changed line, or accept the rejection
const rejectedLinesSchema = Joi.object({
  lines: Joi.array().min(1).max(2000).required().items(Joi.object({
    lineId: Joi.string().pattern(OBJECT_ID).required().messages({ 'string.pattern.base': 'Line id must be a valid ObjectId', 'any.required': 'Choose the item' }),
    action: Joi.string().valid('resubmit', 'accept').required().messages({ 'any.only': 'Choose Resubmit or Accept rejection', 'any.required': 'Choose Resubmit or Accept rejection' }),
    // Left out: the line keeps its quantity
    quantity: quantitySchema.allow(null, ''),
    specification: text(),
    remarks: text(),
  }).required()).messages({ 'array.base': 'Choose Resubmit or Accept rejection for the rejected items', 'any.required': 'Choose Resubmit or Accept rejection for the rejected items' }),
});

/** Line ids of one MR: a list, or one id on its own */
const lineIdsSchema = Joi.alternatives().try(
  Joi.array().max(500).items(Joi.string().pattern(OBJECT_ID).messages({ 'string.pattern.base': 'Line id must be a valid ObjectId' })),
  Joi.string().pattern(OBJECT_ID).messages({ 'string.pattern.base': 'Line id must be a valid ObjectId' })
).messages({ 'alternatives.match': 'Choose the items (line ids)' });

// Send for RFQ (Review step 3): the lines to send (none given: every line waiting to be sent)
const sendForRfqSchema = Joi.object({ lineIds: lineIdsSchema.allow(null) });

// Undo send (Review step 3): the lines to take back
const undoSendSchema = Joi.object({ lineIds: lineIdsSchema.required().messages({ 'any.required': 'Choose the item to take back' }) });

// Send back to Review (buyer): the lines (or the waiting row's item type) and the reason, as text
const sendBackSchema = Joi.object({
  lineIds: lineIdsSchema.allow(null),
  itemType: Joi.string().pattern(/^[a-z]{2,20}$/).allow(null, ''),
  reason: Joi.string().trim().min(5).max(500).required().messages({
    'string.base': 'Give the reason for sending it back',
    'any.required': 'Give the reason for sending it back (at least 5 characters)',
    'string.min': 'Give the reason for sending it back (at least 5 characters)',
    'string.empty': 'Give the reason for sending it back (at least 5 characters)',
  }),
});

// MR made from a Job Card (its lines come from the Job Card): only these header fields may be given
const fromJobCardSchema = Joi.object({
  department: Joi.string().pattern(OBJECT_ID).allow(null, ''),
  requestingDepartment: Joi.alternatives().try(
    Joi.string().valid('pre-press', 'printing', 'post-press', 'packing', 'production', 'store', 'other').insensitive(),
    Joi.string().pattern(OBJECT_ID)
  ).allow(null, ''),
  requiredDate: strictDate({ notPast: true }).allow(null, ''),
  urgencyLevel: Joi.string().valid(...Object.values(URGENCY_LEVEL)).allow(null, ''),
  remarks: text(),
});

const rejectSchema = Joi.object({
  reason: Joi.string().trim().min(10).required().messages({
    'string.min': 'Rejection reason must be at least 10 characters',
    'any.required': 'Rejection reason is required',
    'string.empty': 'Rejection reason cannot be empty',
  }),
  reviewVersion: Joi.number().integer().min(0).allow(null),
});

// Cancel schema
const cancelSchema = Joi.object({
  reason: Joi.string().trim().max(500).allow('', null),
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
  mrStatus: Joi.string().valid(...Object.values(MR_STATUS)),
  urgencyLevel: Joi.string().valid(...Object.values(URGENCY_LEVEL)),
  filter: Joi.string().allow('', null),
});

module.exports = {
  MAX_QTY,
  MAX_LINES,
  istDay,
  rejectedLinesSchema,
  sendForRfqSchema,
  undoSendSchema,
  sendBackSchema,
  fromJobCardSchema,
  reviewLinesSchema,
  editDecisionsSchema,
  closeSchema,
  substituteSchema,
  signOffSchema,
  createSchema,
  updateSchema,
  idParamSchema,
  jobCardIdParamSchema,
  approveSchema,
  rejectSchema,
  cancelSchema,
  querySchema,
};
