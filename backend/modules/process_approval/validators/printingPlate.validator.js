const { Joi, patterns } = require('../../../validators');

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
 * Printing side schema
 */
const printingSideSchema = Joi.object({
  colors: colorsSchema.default({}),
  pantoneInkCodes: Joi.array().items(patterns.objectId).default([]),
}).unknown(true);

/**
 * Extra Plate Details and Reasons Schemas
 */
const extraPlateDetailsSchema = Joi.object({
  front: Joi.object({
    c: Joi.string().allow('', null),
    m: Joi.string().allow('', null),
    y: Joi.string().allow('', null),
    k: Joi.string().allow('', null),
  }).default({}),
  back: Joi.object({
    c: Joi.string().allow('', null),
    m: Joi.string().allow('', null),
    y: Joi.string().allow('', null),
    k: Joi.string().allow('', null),
  }).default({}),
}).unknown(true);

const extraPlateColorReasonsSchema = Joi.object({
  front: Joi.object({
    c: Joi.string().allow('', null),
    m: Joi.string().allow('', null),
    y: Joi.string().allow('', null),
    k: Joi.string().allow('', null),
    pantone: Joi.string().allow('', null),
  }).default({}),
  back: Joi.object({
    c: Joi.string().allow('', null),
    m: Joi.string().allow('', null),
    y: Joi.string().allow('', null),
    k: Joi.string().allow('', null),
    pantone: Joi.string().allow('', null),
  }).default({}),
}).unknown(true);

/**
 * Extra Plate Entry Schema
 */
const extraPlateEntrySchema = Joi.object({
  entryDesignerName: Joi.string().trim().max(200).allow('', null),
  entryDate: Joi.date().allow(null, ''),
  extraFrontSide: printingSideSchema.default({}),
  extraBackSide: printingSideSchema.default({}),
  extraPlateDetails: extraPlateDetailsSchema.default({}),
  extraPlateColorReasons: extraPlateColorReasonsSchema.default({}),
  createdAt: Joi.date().allow(null, ''),
}).unknown(true);

/**
 * Create PrintingPlate validation schema
 */
const createPrintingPlateSchema = Joi.object({
  jobCardNo: patterns.objectId.allow(null),
  salesOrderBookingId: patterns.objectId.allow(null),

  designerName: Joi.string().trim().max(200).allow('', null),
  plateType: Joi.string().trim().max(100).allow('', null),
  vendorName: Joi.string().trim().max(200).allow('', null),
  printingPlateMachine: Joi.string().trim().max(200).allow('', null),
  date: Joi.date().allow('', null),

  printingFrontSide: printingSideSchema.default({}),
  noOfFrontPlate: Joi.number().integer().min(0).allow(null),
  printingBackSide: printingSideSchema.default({}),
  noOfBackPlate: Joi.number().integer().min(0).allow(null),

  extraPlate: Joi.boolean().default(false),
  noOfExtraPlates: Joi.number().integer().min(0).default(0),
  extraFrontSide: printingSideSchema.default({}),
  extraBackSide: printingSideSchema.default({}),
  extraPlateEntries: Joi.array().items(extraPlateEntrySchema).default([]),
  extraPlateReason: Joi.string().trim().max(500).allow('', null),
  otherReason: Joi.string().trim().max(500).allow('', null),
  extraPlateDate: Joi.date().allow(null, ''),

  printingPlateStatus: Joi.string().trim().max(50).allow('', null),
  previousStatus: Joi.string().trim().max(50).allow('', null),
  status: patterns.status.default(1),
}).unknown(true);

/**
 * Update PrintingPlate validation schema
 */
const updatePrintingPlateSchema = Joi.object({
  jobCardNo: patterns.objectId.allow(null),
  salesOrderBookingId: patterns.objectId.allow(null),

  designerName: Joi.string().trim().max(200).allow('', null),
  plateType: Joi.string().trim().max(100).allow('', null),
  vendorName: Joi.string().trim().max(200).allow('', null),
  printingPlateMachine: Joi.string().trim().max(200).allow('', null),
  date: Joi.date().allow('', null),

  printingFrontSide: printingSideSchema.allow(null),
  noOfFrontPlate: Joi.number().integer().min(0).allow(null),
  printingBackSide: printingSideSchema.allow(null),
  noOfBackPlate: Joi.number().integer().min(0).allow(null),

  extraPlate: Joi.boolean().allow(null),
  noOfExtraPlates: Joi.number().integer().min(0).allow(null),
  extraFrontSide: printingSideSchema.allow(null),
  extraBackSide: printingSideSchema.allow(null),
  extraPlateEntries: Joi.array().items(extraPlateEntrySchema).allow(null),
  extraPlateReason: Joi.string().trim().max(500).allow('', null),
  otherReason: Joi.string().trim().max(500).allow('', null),
  extraPlateDate: Joi.date().allow(null, ''),

  printingPlateStatus: Joi.string().trim().max(50).allow('', null),
  previousStatus: Joi.string().trim().max(50).allow('', null),
  status: patterns.status,
  _editReasons: Joi.any().optional(),
  editReasons: Joi.any().optional(),
}).unknown(true);

const sendPlateSchema = Joi.object({
  plateRequirements: Joi.string().trim().max(2000).allow("", null),
  plateFileUrl: Joi.string().trim().allow("", null),
  vendorName: Joi.string().allow(null, ""),
  printingPlateMachine: Joi.string().trim().max(200).allow('', null),
  emailRecipients: Joi.object({
    sendToManual: Joi.boolean().default(false),
    sendToVendor: Joi.boolean().default(false),
    manualEmail: Joi.string().trim().allow("", null),
  })
    .required()
    .custom((value, helpers) => {
      if (!value.sendToManual && !value.sendToVendor) {
        return helpers.error("any.custom", {
          message: "Select at least one email recipient (Vendor or Any Other(CC)).",
        });
      }
      return value;
    }, "at least one recipient validation"),
}).unknown(true);

module.exports = {
  createPrintingPlateSchema,
  updatePrintingPlateSchema,
  sendPlateSchema,
};
