const Joi = require('joi');
const { RETURN_DECISIONS } = require('../services/enums');
const { notAfterToday } = require('../../../core/utils/businessDate'); // today = company time zone, not UTC

// The day the rejected goods left our store: today or earlier (company time)
const dispatchDateField = Joi.date().custom(notAfterToday).messages({ 'date.max': 'The dispatch date cannot be in the future' });

// Common patterns
const objectIdPattern = /^[0-9a-fA-F]{24}$/;

// Parameter schemas
const idParamSchema = Joi.object({
  id: Joi.string().pattern(objectIdPattern).required().messages({
    'string.pattern.base': 'Invalid Purchase Return ID format',
  }),
});

const grnIdParamSchema = Joi.object({
  grnId: Joi.string().pattern(objectIdPattern).required().messages({
    'string.pattern.base': 'Invalid GRN ID format',
  }),
});

const supplierIdParamSchema = Joi.object({
  supplierId: Joi.string().pattern(objectIdPattern).required().messages({
    'string.pattern.base': 'Invalid Supplier ID format',
  }),
});

// Item schema (update)
const itemSchema = Joi.object({
  grnItemIndex: Joi.number().integer().min(0),
  itemType: Joi.string().valid('paper', 'ink', 'films', 'packing', 'other').allow('').default('other'),
  item: Joi.string().pattern(objectIdPattern).allow('', null), // Optional - may not have linked item
  itemModel: Joi.string().valid('Paper', 'InkAndChemical').allow('', null),
  itemCode: Joi.string().allow('', null),
  itemName: Joi.string().trim().allow('').default('Item'),
  specification: Joi.string().allow('', null),
  unit: Joi.string().trim().allow('').default('Pcs'),
  rejectedQty: Joi.number().min(0).default(0),
  returnQty: Joi.number().min(0).required(),
  rejectionReason: Joi.string().allow('', null),
  rejectionReasonCode: Joi.string().valid(
    'gsm_not_matching',
    'size_incorrect',
    'physical_damage',
    'wrong_shade',
    'moisture_high',
    'poor_surface',
    'wrong_brand',
    'expired',
    'quantity_mismatch',
    'other'
  ).allow('', null).default('other'),
  rate: Joi.number().min(0).default(0),
  amount: Joi.number().min(0).default(0), // Added - calculated as returnQty * rate
  gstPercent: Joi.number().min(0).max(100).default(18),
  cgstAmount: Joi.number().min(0).default(0),
  sgstAmount: Joi.number().min(0).default(0),
  igstAmount: Joi.number().min(0).default(0),
  hsnCode: Joi.string().allow('', null),
  remarks: Joi.string().allow('', null),
});

// Update schema
const updateSchema = Joi.object({
  returnDate: Joi.date(),
  returnType: Joi.string().valid('rejection', 'excess', 'damaged_in_transit', 'wrong_item'),
  disposition: Joi.string().valid('return_to_vendor', 'scrap', 'rework', 'hold'),
  dispositionRemarks: Joi.string().allow(''),
  items: Joi.array().items(itemSchema).min(1),
  remarks: Joi.string().allow(''),
});

// Send to vendor schema
const sendToVendorSchema = Joi.object({
  sendVia: Joi.string().valid('email', 'manual').default('email'),
  note: Joi.string().trim().max(1000).allow(''),
  dispatchDate: dispatchDateField,
  dispatchChallanNo: Joi.string().allow(''),
  transporterName: Joi.string().allow(''),
  vehicleNumber: Joi.string().allow(''),
  lrNumber: Joi.string().allow(''),
});

// Cancel schema (draft returns only): what happens to the rejected goods is required by the service
const cancelSchema = Joi.object({
  reason: Joi.string().allow(''),
  disposition: Joi.string().valid('kept', 'scrapped').messages({ 'any.only': 'Disposition must be "kept" or "scrapped"' }),
});

// Supplier's decision recorded by staff (phone / email)
const decisionSchema = Joi.object({
  type: Joi.string().valid(...RETURN_DECISIONS.map((d) => d.value)).required(),
  promisedDate: Joi.when('type', { is: 'replacement', then: Joi.date().required(), otherwise: Joi.any().strip() }),
  // Debit note: freight / unloading paid on the rejected goods, recovered from the supplier (0 = none)
  recoveredCharges: Joi.when('type', {
    is: 'debit_note',
    then: Joi.object({ freight: Joi.number().min(0).max(1e7).default(0), unloading: Joi.number().min(0).max(1e7).default(0) }),
    otherwise: Joi.any().strip(),
  }),
  remarks: Joi.string().trim().max(1000).allow(''),
  byName: Joi.string().trim().max(120).allow(''),
});

// Reason for switching a late replacement to a debit note
const reasonSchema = Joi.object({
  reason: Joi.string().trim().min(5).max(500).required(),
});

// Goods physically sent back to the supplier
const goodsReturnedSchema = Joi.object({
  dispatchDate: dispatchDateField,
  dispatchChallanNo: Joi.string().trim().allow(''),
  transporterName: Joi.string().trim().allow(''),
  vehicleNumber: Joi.string().trim().allow(''),
  lrNumber: Joi.string().trim().allow(''),
});

// Review of rejected goods (keep = use as is / retest / scrap per line) and the retest result (passed / failed)
const qtyField = Joi.number().min(0).allow(null, '');
const reviewSchema = Joi.object({
  // How many review entries the page showed: a second click / someone else's review in between is refused
  reviewSeq: Joi.number().integer().min(0),
  note: Joi.string().trim().min(5).max(500).required().messages({ 'string.min': 'Write the review note (at least 5 characters)', 'any.required': 'Write the review note', 'string.empty': 'Write the review note' }),
  lines: Joi.array().min(1).max(500).required().items(Joi.object({
    lineId: Joi.string().pattern(objectIdPattern).required(),
    keep: qtyField, retest: qtyField, scrap: qtyField,
  })),
});
const retestResultSchema = Joi.object({
  note: Joi.string().trim().allow('').max(500),
  lines: Joi.array().min(1).max(500).required().items(Joi.object({
    lineId: Joi.string().pattern(objectIdPattern).required(),
    passed: qtyField, failed: qtyField,
  })),
});

module.exports = {
  reviewSchema,
  retestResultSchema,
  decisionSchema,
  reasonSchema,
  goodsReturnedSchema,
  idParamSchema,
  grnIdParamSchema,
  supplierIdParamSchema,
  updateSchema,
  sendToVendorSchema,
  cancelSchema,
};
