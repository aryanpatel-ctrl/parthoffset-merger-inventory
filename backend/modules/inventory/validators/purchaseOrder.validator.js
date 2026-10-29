const { Joi } = require('../../../validators');
const { PO_STATUS } = require('../../../config/constants');
const { isValidGstin } = require('../services/supplierTax');

// Delivery today is allowed; only earlier days are refused
const notBeforeToday = (value, helpers) => {
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  return new Date(value) < startOfToday ? helpers.error('date.min') : value;
};
const charge = Joi.number().min(0).max(1e9).messages({ 'number.min': 'Charges cannot be negative' });
// A supplier GSTIN typed on the PO: 15 characters (state code, PAN, entity, Z, check character); the service also
// checks it is the supplier's own
const gstin = Joi.string().trim().uppercase().allow('', null).custom((value, helpers) => (
  !value || isValidGstin(value) ? value : helpers.message(`Supplier GSTIN "${value}" is not valid: it must be 15 characters like 24ABCDE1234F1Z5`)
));
// The PO lines sent: each line id at most once (R9: a repeated id would count one line's receipts twice)
const poItems = () => Joi.array().items(poItemSchema).custom((lines, helpers) => {
  const first = new Map();
  for (let i = 0; i < lines.length; i += 1) {
    const id = lines[i]?._id ? String(lines[i]._id) : null;
    if (id && first.has(id)) return helpers.message(`Line ${i + 1} appears twice (the same PO line as line ${first.get(id) + 1}). Reload and try again.`);
    if (id) first.set(id, i);
  }
  return lines;
});

// Common item schema for PO
const poItemSchema = Joi.object({
  // The line's own id when an existing PO is edited: the server keeps the line (its receipts, bills and returns
  // point to it by this id) instead of creating a new line
  _id: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).allow(null).empty(''),
  itemType: Joi.string()
    .valid('paper', 'ink', 'films', 'packing', 'other')
    .required()
    .messages({
      'any.only': 'Item type must be one of: paper, ink, films, packing, other',
      'any.required': 'Item type is required',
    }),
  item: Joi.alternatives()
    .try(
      Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
      Joi.string().allow(''),
      Joi.allow(null)
    )
    .optional()
    .messages({
      'string.pattern.base': 'Item must be a valid ObjectId',
    }),
  // Films / packing / other lines have no master item, so no model either (null)
  itemModel: Joi.string()
    .valid('Paper', 'InkAndChemical')
    .when('item', {
      is: Joi.exist().not(null, ''),
      then: Joi.required(),
      otherwise: Joi.optional().allow(null),
    }),
  itemCode: Joi.string().trim().allow('', null),
  itemName: Joi.string().trim().required().messages({
    'any.required': 'Item name is required',
    'string.empty': 'Item name cannot be empty',
  }),
  specification: Joi.string().trim().allow('', null),
  quantity: Joi.number().positive().max(1e7).required().messages({
    'number.positive': 'Quantity must be a positive number',
    'number.max': 'Quantity cannot be more than 10,000,000 on one line; check the quantity',
    'any.required': 'Quantity is required',
  }),
  unit: Joi.string().trim().required().messages({
    'any.required': 'Unit is required',
    'string.empty': 'Unit cannot be empty',
  }),
  rate: Joi.number().min(0).max(1e8).required().messages({
    'number.min': 'Rate cannot be negative',
    'number.max': 'Rate cannot be more than ₹100,000,000; check the rate',
    'any.required': 'Rate is required',
  }),
  gstPercent: Joi.number().min(0).max(100).default(18).messages({
    'number.min': 'GST percent cannot be negative',
    'number.max': 'GST percent cannot exceed 100',
  }),
  hsnCode: Joi.string().trim().allow('', null),
  conversionFactor: Joi.number().positive().allow(null),
  stockUom: Joi.string().trim().allow('', null),
  rateContract: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).allow(null, ''),
  rateContractLineId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).allow(null, ''),
  // Delivery schedule per line (#26): the parts may not add up to more than the line quantity
  deliverySchedule: Joi.array().items(Joi.object({
    date: Joi.date().iso().required(),
    quantity: Joi.number().positive().required(),
    remarks: Joi.string().trim().max(200).allow('', null),
  })).max(50).custom((value, helpers) => {
    const qty = Number(helpers.state.ancestors[0]?.quantity) || 0;
    const total = value.reduce((t, s) => t + (Number(s.quantity) || 0), 0);
    if (qty && total > qty + 1e-9) return helpers.message(`The delivery schedule adds up to ${total}, more than the line quantity ${qty}`);
    return value;
  }).allow(null),
  discountPercent: Joi.number().min(0).max(100).default(0).messages({
    'number.max': 'Discount cannot exceed 100%',
  }),
  cgstAmount: Joi.number().min(0).default(0),
  sgstAmount: Joi.number().min(0).default(0),
  igstAmount: Joi.number().min(0).default(0),
  mrItemIndex: Joi.number().integer().min(0).allow(null),
  // MR line id this line orders (preferred over mrItemIndex; filled in by the server when left out)
  mrItemId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).allow(null).empty(''),
  remarks: Joi.string().trim().allow('', null),
});

// Create PO schema
const createSchema = Joi.object({
  supplier: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .required()
    .messages({
      'string.pattern.base': 'Supplier must be a valid ObjectId',
      'any.required': 'Supplier is required',
    }),
  materialRequisition: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, '')
    .messages({
      'string.pattern.base': 'Material Requisition must be a valid ObjectId',
    }),
  linkedRfq: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, '')
    .messages({
      'string.pattern.base': 'Linked RFQ must be a valid ObjectId',
    }),
  // Vendor info (denormalized)
  supplierGstNo: gstin,
  supplierAddress: Joi.string().trim().allow('', null),
  contactPerson: Joi.string().trim().allow('', null),
  contactPhone: Joi.string().trim().allow('', null),
  items: poItems().min(1).required().messages({
    'array.min': 'At least one item is required',
    'any.required': 'Items are required',
  }),
  expectedDeliveryDate: Joi.date().iso().required().custom(notBeforeToday).messages({
    'date.min': 'Expected delivery date cannot be in the past',
    'any.required': 'Expected delivery date is required',
  }),
  deliveryAddress: Joi.string().trim().allow('', null),
  modeOfTransport: Joi.string()
    .valid('road', 'rail', 'air', 'sea', 'courier', 'other')
    .allow(null, ''),
  paymentTerms: Joi.string().trim().default('net_30'),
  termsAndConditions: Joi.string().trim().allow('', null),
  specialInstructions: Joi.string().trim().allow('', null),
  authorizedSignatory: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, '')
    .messages({
      'string.pattern.base': 'Authorized Signatory must be a valid ObjectId',
    }),
  // A cleared field comes as null: the default validity then applies
  poValidity: Joi.number().integer().min(1).allow(null).empty(null).default(30),
  discountPercent: Joi.number().min(0).max(100).default(0),
  freightCharges: charge.default(0),
  packingCharges: charge.default(0),
  otherCharges: charge.default(0),
  remarks: Joi.string().trim().allow('', null),
});

// Update PO schema (more flexible)
const updateSchema = Joi.object({
  supplier: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .messages({
      'string.pattern.base': 'Supplier must be a valid ObjectId',
    }),
  materialRequisition: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, ''),
  linkedRfq: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, ''),
  supplierGstNo: gstin,
  supplierAddress: Joi.string().trim().allow('', null),
  contactPerson: Joi.string().trim().allow('', null),
  contactPhone: Joi.string().trim().allow('', null),
  items: poItems().min(1),
  expectedDeliveryDate: Joi.date().iso().custom(notBeforeToday).messages({
    'date.min': 'Expected delivery date cannot be in the past',
  }),
  deliveryAddress: Joi.string().trim().allow('', null),
  modeOfTransport: Joi.string()
    .valid('road', 'rail', 'air', 'sea', 'courier', 'other')
    .allow(null, ''),
  paymentTerms: Joi.string().trim(),
  termsAndConditions: Joi.string().trim().allow('', null),
  specialInstructions: Joi.string().trim().allow('', null),
  authorizedSignatory: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, ''),
  // null = the field was cleared (no validity on the PO)
  poValidity: Joi.number().integer().min(1).allow(null),
  discountPercent: Joi.number().min(0).max(100),
  freightCharges: charge,
  packingCharges: charge,
  otherCharges: charge,
  remarks: Joi.string().trim().allow('', null),
}).min(1).messages({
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

// Rejection schema
const rejectSchema = Joi.object({
  reason: Joi.string().trim().min(10).required().messages({
    'string.min': 'Rejection reason must be at least 10 characters',
    'any.required': 'Rejection reason is required',
    'string.empty': 'Rejection reason cannot be empty',
  }),
});

// Cancel schema
// Hold: why (internal, never sent to the supplier); resume: an optional note
const holdSchema = Joi.object({
  reason: Joi.string().trim().min(5).max(500).required().messages({
    'string.min': 'Give the reason for the hold (at least 5 characters)',
    'any.required': 'Give the reason for the hold',
    'string.empty': 'Give the reason for the hold',
  }),
});
const resumeSchema = Joi.object({ note: Joi.string().trim().allow('').max(500) });

// The buyer records the supplier's confirmation (given by phone / in person)
const cancelSchema = Joi.object({
  reason: Joi.string().trim().min(5).max(500).required().messages({
    'string.min': 'Please give a reason for cancelling (at least 5 characters)',
    'any.required': 'Please give a reason for cancelling',
    'string.empty': 'Please give a reason for cancelling',
  }),
});

// Close the rest of a partially received PO short
const shortCloseSchema = Joi.object({
  lines: Joi.array().items(Joi.object({
    poItemId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).required().messages({ 'string.pattern.base': 'Invalid PO line', 'any.required': 'PO line is required' }),
    qty: Joi.number().positive().required().messages({ 'number.positive': 'The quantity to close must be more than 0', 'any.required': 'Quantity is required' }),
  })).min(1).required().messages({ 'array.min': 'Choose at least one line to close short', 'any.required': 'Choose at least one line to close short' }),
  reason: Joi.string().trim().min(5).max(500).required().messages({
    'string.min': 'Give the reason for closing short (at least 5 characters)',
    'any.required': 'Give the reason for closing short',
    'string.empty': 'Give the reason for closing short',
  }),
});

// Send to supplier: email the PO (PDF + confirm link) or mark it as sent manually
const sendSchema = Joi.object({
  sendVia: Joi.string().valid('email', 'whatsapp', 'both', 'manual').default('manual'),
  // Copied on the PO email (the supplier's address is the To); user request 2026-10-23
  cc: Joi.array().items(Joi.string().trim().lowercase().email({ tlds: { allow: false } }).messages({ 'string.email': 'CC: "{#value}" is not a valid email address' })).max(10).default([])
    .messages({ 'array.max': 'CC: at most 10 addresses' }),
});

// Remind the supplier about goods still due (overdue PO)
const remindDeliverySchema = Joi.object({
  note: Joi.string().trim().max(500).allow('', null),
});

// Email the PO again: the CC may change (omitted: the same CC as last time)
const resendEmailSchema = Joi.object({
  cc: Joi.array().items(Joi.string().trim().lowercase().email({ tlds: { allow: false } }).messages({ 'string.email': 'CC: "{#value}" is not a valid email address' })).max(10)
    .messages({ 'array.max': 'CC: at most 10 addresses' }),
});

// Revise a sent PO (change order)
const reviseSchema = Joi.object({
  reason: Joi.string().trim().min(10).max(500).required().messages({
    'string.min': 'Give the reason for the revision (at least 10 characters)',
    'any.required': 'Give the reason for the revision',
    'string.empty': 'Give the reason for the revision',
  }),
});

// Send a rejected PO again unchanged, with a note for the supplier
const reopenSchema = Joi.object({
  note: Joi.string().trim().min(5).max(500).required().messages({
    'string.min': 'Add a short note for the supplier (at least 5 characters)',
    'any.required': 'Add a short note for the supplier',
    'string.empty': 'Add a short note for the supplier',
  }),
});

// Acknowledge schema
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
  poStatus: Joi.string().valid(...Object.values(PO_STATUS)),
  supplier: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  supplierId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  filter: Joi.string().allow('', null),
});

module.exports = {
  remindDeliverySchema,
  resendEmailSchema,
  createSchema,
  updateSchema,
  idParamSchema,
  supplierIdParamSchema,
  rejectSchema,
  cancelSchema,
  holdSchema,
  resumeSchema,
  shortCloseSchema,
  sendSchema,
  reviseSchema,
  reopenSchema,
  querySchema,
};
