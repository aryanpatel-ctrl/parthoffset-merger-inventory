const { Joi } = require('../../../validators');
const { TRANSACTION_TYPE, ITEM_TYPE } = require('../../../config/constants');
const { notAfterToday } = require('../../../core/utils/businessDate'); // today = company time zone, not UTC

// "As on" a calendar day (the stock at the end of that day in India, from the stock ledger); not after today
const asOf = Joi.date().iso().custom(notAfterToday).messages({ 'date.max': 'The "as on" date cannot be in the future', 'date.format': 'The "as on" date must be a date (YYYY-MM-DD)' });

// Stock summary query schema
const stockSummarySchema = Joi.object({
  groupBy: Joi.string().valid('itemType', 'location', 'item', 'lot').default('itemType'),
  asOf,
  itemType: Joi.string().valid(...Object.values(ITEM_TYPE)),
  location: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  belowReorder: Joi.alternatives().try(Joi.boolean(), Joi.string().valid('true', 'false')),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(50),
});

// Stock movement query schema
const stockMovementSchema = Joi.object({
  fromDate: Joi.date().iso().required().messages({
    'any.required': 'From date is required',
  }),
  toDate: Joi.date().iso().min(Joi.ref('fromDate')).required().messages({
    'any.required': 'To date is required',
    'date.min': 'To date must be after from date',
  }),
  itemType: Joi.string().valid(...Object.values(ITEM_TYPE)),
  transactionType: Joi.string().valid(...Object.values(TRANSACTION_TYPE)),
  location: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(20),
});

// Low stock query schema
const lowStockSchema = Joi.object({
  itemType: Joi.string().valid(...Object.values(ITEM_TYPE)),
  location: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(20),
});

// Dead stock query schema
const deadStockSchema = Joi.object({
  daysWithoutMovement: Joi.number().integer().min(1).max(365).default(90),
  itemType: Joi.string().valid(...Object.values(ITEM_TYPE)),
  location: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(20),
});

// Transaction history query schema
const transactionHistorySchema = Joi.object({
  fromDate: Joi.date().iso(),
  toDate: Joi.date().iso().min(Joi.ref('fromDate')),
  transactionType: Joi.string().valid(...Object.values(TRANSACTION_TYPE)),
  itemType: Joi.string().valid(...Object.values(ITEM_TYPE)),
  itemName: Joi.string().trim(),
  referenceNumber: Joi.string().trim(),
  userId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(20),
});

// Vendor purchase query schema
const vendorPurchaseSchema = Joi.object({
  fromDate: Joi.date().iso(),
  toDate: Joi.date().iso().min(Joi.ref('fromDate')),
  vendorId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  supplierId: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(20),
});

// Consumption report query schema
const consumptionSchema = Joi.object({
  fromDate: Joi.date().iso(),
  toDate: Joi.date().iso().min(Joi.ref('fromDate')),
  itemType: Joi.string().valid(...Object.values(ITEM_TYPE)),
  department: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(100).default(50),
});

// Dashboard query schemas
const recentTransactionsSchema = Joi.object({
  limit: Joi.number().integer().min(1).max(50).default(10),
});

const monthlyTrendSchema = Joi.object({
  months: Joi.number().integer().min(1).max(24).default(6),
});

const topItemsSchema = Joi.object({
  limit: Joi.number().integer().min(1).max(50).default(10),
});

const expiringItemsSchema = Joi.object({
  days: Joi.number().integer().min(1).max(365).default(30),
});

// Stock aging query schema
const stockAgingSchema = Joi.object({
  itemType: Joi.string().valid(...Object.values(ITEM_TYPE)),
  location: Joi.string().pattern(/^[0-9a-fA-F]{24}$/),
  bucket: Joi.string().valid('0_30', '31_60', '61_90', '91_180', 'over_180'),
  asOf,
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(200).default(50),
});

module.exports = {
  stockSummarySchema,
  stockMovementSchema,
  lowStockSchema,
  deadStockSchema,
  stockAgingSchema,
  transactionHistorySchema,
  vendorPurchaseSchema,
  consumptionSchema,
  recentTransactionsSchema,
  monthlyTrendSchema,
  topItemsSchema,
  expiringItemsSchema,
};
