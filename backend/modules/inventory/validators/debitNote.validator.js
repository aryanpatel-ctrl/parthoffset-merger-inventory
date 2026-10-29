const Joi = require('joi');

// Common patterns
const objectIdPattern = /^[0-9a-fA-F]{24}$/;

// Parameter schemas
const idParamSchema = Joi.object({
  id: Joi.string().pattern(objectIdPattern).required().messages({
    'string.pattern.base': 'Invalid Debit Note ID format',
  }),
});

const vendorIdParamSchema = Joi.object({
  vendorId: Joi.string().pattern(objectIdPattern).required().messages({
    'string.pattern.base': 'Invalid Vendor ID format',
  }),
});

const prIdParamSchema = Joi.object({
  prId: Joi.string().pattern(objectIdPattern).required().messages({
    'string.pattern.base': 'Invalid Purchase Return ID format',
  }),
});

// Item schema
const itemSchema = Joi.object({
  description: Joi.string().required().trim(),
  quantity: Joi.number().min(0).required(),
  unit: Joi.string().required().trim(),
  rate: Joi.number().min(0).required(),
  hsnCode: Joi.string().allow(''),
  gstPercent: Joi.number().min(0).max(100),
  cgstAmount: Joi.number().min(0),
  sgstAmount: Joi.number().min(0),
  igstAmount: Joi.number().min(0),
  amount: Joi.number().min(0),
});

// Create schema (for manual creation)
const createSchema = Joi.object({
  purchaseReturn: Joi.string().pattern(objectIdPattern),
  vendor: Joi.string().pattern(objectIdPattern).required(),
  purchaseOrder: Joi.string().pattern(objectIdPattern),
  grn: Joi.string().pattern(objectIdPattern),
  debitNoteDate: Joi.date().required(),
  dueDate: Joi.date(),
  debitNoteType: Joi.string()
    .valid('goods_return', 'price_difference', 'quality_claim', 'shortage')
    .required(),
  items: Joi.array().items(itemSchema).min(1).required(),
  remarks: Joi.string().allow(''),
});

// Update schema
const updateSchema = Joi.object({
  debitNoteDate: Joi.date(),
  dueDate: Joi.date(),
  debitNoteType: Joi.string().valid('goods_return', 'price_difference', 'quality_claim', 'shortage'),
  items: Joi.array().items(itemSchema).min(1),
  remarks: Joi.string().allow(''),
});

// Settle schema
const settleSchema = Joi.object({
  settledAmount: Joi.number().min(0).required(),
  settledAgainst: Joi.string().allow(''),
  settlementRemarks: Joi.string().allow(''),
  bankDetails: Joi.object({
    bankName: Joi.string().allow(''),
    accountNumber: Joi.string().allow(''),
    transactionRef: Joi.string().allow(''),
    transactionDate: Joi.date(),
  }),
});

// Dispute schema
const disputeSchema = Joi.object({
  reason: Joi.string().allow(''),
});

// Settle a dispute
const resolveDisputeSchema = Joi.object({
  action: Joi.string().valid('accept', 'cancel').required().messages({ 'any.only': 'Choose accept or cancel', 'any.required': 'Choose accept or cancel' }),
  reason: Joi.when('action', {
    is: 'cancel',
    then: Joi.string().trim().min(5).max(500).required().messages({ 'string.min': 'Give the reason (at least 5 characters)', 'any.required': 'Give the reason for cancelling', 'string.empty': 'Give the reason for cancelling' }),
    otherwise: Joi.string().trim().max(500).allow(''),
  }),
});

// Cancel schema
const cancelSchema = Joi.object({
  reason: Joi.string().allow(''),
});

module.exports = {
  idParamSchema,
  vendorIdParamSchema,
  prIdParamSchema,
  createSchema,
  updateSchema,
  settleSchema,
  disputeSchema,
  resolveDisputeSchema,
  cancelSchema,
};
