const { Joi } = require('../../../validators');
const { VARIANCE_REASON_CODES } = require('../services/enums');
const { notAfterToday } = require('../../../core/utils/businessDate'); // today = company time zone, not UTC
const { GRN_STATUS } = require('../../../config/constants');

// GRN item schema for creation
// Weight checked at receipt / QC (paper and other heavy goods)
const weightFields = {
  weight: Joi.number().min(0).allow(null),
  weightUnit: Joi.string().valid('kg', 'gm', 'ton').allow(null, ''),
};

const grnItemSchema = Joi.object({
  // The PO line: its _id (preferred), or its position on the PO
  poItemId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).allow(null, '').messages({
    'string.pattern.base': 'PO line must be a valid ObjectId',
  }),
  // GST classification, copied from the PO line (B6)
  hsnCode: Joi.string().trim().allow('', null),
  challanQty: Joi.number().min(0).allow(null),
  varianceReason: Joi.object({ code: Joi.string().valid(...VARIANCE_REASON_CODES).required(), text: Joi.string().trim().max(300).allow('', null) }).allow(null),
  conversionFactor: Joi.number().positive().allow(null),
  stockUom: Joi.string().trim().allow('', null),
  retestDate: Joi.date().iso().allow(null, ''),
  poItemIndex: Joi.number().integer().min(0).allow(null).messages({
    'number.min': 'PO item index cannot be negative',
  }),
  receivedQty: Joi.number().min(0).required().messages({
    'number.min': 'Received quantity cannot be negative',
    'any.required': 'Received quantity is required',
  }),
  acceptedQty: Joi.number().min(0).messages({
    'number.min': 'Accepted quantity cannot be negative',
  }),
  rejectedQty: Joi.number().min(0).default(0).messages({
    'number.min': 'Rejected quantity cannot be negative',
  }),
  rejectionReason: Joi.string().trim().allow('', null),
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
  ).allow(null),
  batchNumber: Joi.string().trim().allow('', null),
  expiryDate: Joi.date().iso().allow(null),
  manufacturingDate: Joi.date().iso().allow(null),
  storageLocation: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .allow(null, '')
    .messages({
      'string.pattern.base': 'Storage location must be a valid ObjectId',
    }),
  locationName: Joi.string().trim().allow('', null),
  qcStatus: Joi.string().valid('pending', 'passed', 'failed', 'partial').default('pending'),
  qcRemarks: Joi.string().trim().allow('', null),
  ...weightFields,
}).or('poItemId', 'poItemIndex').messages({
  'object.missing': 'Each line needs its PO line (poItemId or poItemIndex)',
});

// Create GRN schema
const createSchema = Joi.object({
  // Made from a gate entry (#29): its header details and challan quantities come over
  gateEntry: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).allow(null, ''),
  purchaseOrder: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .required()
    .messages({
      'string.pattern.base': 'Purchase Order must be a valid ObjectId',
      'any.required': 'Purchase Order is required',
    }),
  receiptDate: Joi.date().iso().custom(notAfterToday).required().messages({
    'date.max': 'Receipt date cannot be in the future',
    'any.required': 'Receipt date is required',
  }),
  challanNumber: Joi.string().trim().allow('', null),
  challanDate: Joi.date().iso().allow(null),
  vehicleNumber: Joi.string().trim().allow('', null),
  supplierInvoiceNo: Joi.string().trim().allow('', null),
  supplierInvoiceDate: Joi.date().iso().allow(null, ''),
  driverName: Joi.string().trim().allow('', null),
  numberOfPackages: Joi.number().integer().min(0).allow(null),
  receivingWarehouse: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).allow(null, ''),
  transporterName: Joi.string().trim().allow('', null),
  lrNumber: Joi.string().trim().allow('', null),
  lotNumber: Joi.string().trim().allow('', null),
  dcChallan: Joi.object({
    name: Joi.string().trim().allow('', null),
    path: Joi.string().trim().allow('', null),
  }).allow(null),
  items: Joi.array().items(grnItemSchema).min(1).required().messages({
    'array.min': 'At least one item is required',
    'any.required': 'Items are required',
  }),
  qualityCheckRequired: Joi.boolean().default(true),
  remarks: Joi.string().trim().allow('', null),
  // Attachments (inspection reports, photos, invoices)
  attachments: Joi.array().items(Joi.object({
    name: Joi.string().trim().required(),
    path: Joi.string().trim().required(),
  })).default([]),
});

// Attachment schema for wireframe-style uploads
const attachmentSchema = Joi.object({
  name: Joi.string().trim().required(),
  path: Joi.string().trim().required(),
});

// Update GRN schema (editable in draft and pending_qc status)
const updateSchema = Joi.object({
  receiptDate: Joi.date().iso().custom(notAfterToday),
  challanNumber: Joi.string().trim().allow('', null),
  challanDate: Joi.date().iso().allow(null),
  vehicleNumber: Joi.string().trim().allow('', null),
  supplierInvoiceNo: Joi.string().trim().allow('', null),
  supplierInvoiceDate: Joi.date().iso().allow(null, ''),
  driverName: Joi.string().trim().allow('', null),
  numberOfPackages: Joi.number().integer().min(0).allow(null),
  receivingWarehouse: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).allow(null, ''),
  transporterName: Joi.string().trim().allow('', null),
  lrNumber: Joi.string().trim().allow('', null),
  lotNumber: Joi.string().trim().allow('', null),
  dcChallan: Joi.object({
    name: Joi.string().trim().allow('', null),
    path: Joi.string().trim().allow('', null),
  }).allow(null),
  items: Joi.array().items(grnItemSchema).min(1),
  qualityCheckRequired: Joi.boolean(),
  remarks: Joi.string().trim().allow('', null),
  // Attachments (inspection reports, photos, invoices)
  // No default: an edit that does not send attachments keeps the ones uploaded (S8)
  attachments: Joi.array().items(attachmentSchema),
  // Accepted here only so an edit carrying them is answered by the service: refused by name while in QC, ignored on
  // a draft (the inspector, QC date and notes are recorded by Complete QC under the inspector's own login)
  qualityCheckedBy: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).allow(null, ''),
  qualityCheckDate: Joi.date().iso().allow(null),
  qualityCheckNotes: Joi.string().trim().allow('', null),
  grnStatus: Joi.string().valid('draft', 'pending_qc'),
  purchaseOrder: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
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

// PO ID parameter schema
const poIdParamSchema = Joi.object({
  poId: Joi.string()
    .pattern(/^[0-9a-fA-F]{24}$/)
    .required()
    .messages({
      'string.pattern.base': 'Invalid PO ID format',
      'any.required': 'PO ID is required',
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

// QC item schema
const qcItemSchema = Joi.object({
  itemIndex: Joi.number().integer().min(0).required(),
  // Optional: the server works it out from the quantities ("failed" = reject everything received)
  qcStatus: Joi.string().valid('passed', 'failed', 'partial', 'pending'),
  qcRemarks: Joi.string().trim().allow('', null),
  acceptedQty: Joi.number().min(0),
  rejectedQty: Joi.number().min(0),
  rejectionReason: Joi.string().trim().allow('', null),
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
  ).allow(null, ''),
  ...weightFields,
});

// Complete QC schema
const completeQCSchema = Joi.object({
  items: Joi.array().items(qcItemSchema).min(1).required().messages({
    'array.min': 'At least one item QC result is required',
    'any.required': 'Items QC results are required',
  }),
  qualityCheckNotes: Joi.string().trim().allow('', null),
  // Who inspected and when (default: the user completing QC, now); the date may not be after today (company time)
  qualityCheckedBy: Joi.string().pattern(/^[0-9a-fA-F]{24}$/).allow(null, '').messages({
    'string.pattern.base': 'Inspector must be a valid user',
  }),
  qualityCheckDate: Joi.date().iso().custom(notAfterToday).allow(null, '').messages({
    'date.max': 'QC date cannot be in the future',
  }),
  // Inspection photos / reports, saved with the result (left out: the GRN keeps the ones it has)
  attachments: Joi.array().items(attachmentSchema),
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
  grnStatus: Joi.string().valid(...Object.values(GRN_STATUS)),
  supplier: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  purchaseOrder: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  postedToInventory: Joi.boolean(),
  filter: Joi.string().allow('', null),
});

module.exports = {
  createSchema,
  updateSchema,
  idParamSchema,
  poIdParamSchema,
  supplierIdParamSchema,
  completeQCSchema,
  cancelSchema,
  querySchema,
};
