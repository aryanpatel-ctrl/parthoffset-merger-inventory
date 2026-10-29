const mongoose = require('mongoose');
const ApiError = require('../../../core/utils/ApiError');
const { assertNotReferenced } = require('../../../core/utils/referenceGuard');

/**
 * Which open documents use each master record. A master record cannot be deleted while any of
 * these exist (it can be disabled instead). Closed / cancelled / completed documents do not block.
 */
const OPEN = {
  po: { poStatus: { $nin: ['received', 'cancelled'] } },
  rfq: { rfqStatus: { $nin: ['closed', 'po_generated', 'cancelled'] } },
  grn: { grnStatus: { $nin: ['posted', 'cancelled'] } },
  purchaseReturn: { returnStatus: { $nin: ['credit_received', 'replacement_received', 'closed', 'cancelled'] } },
  debitNote: { debitNoteStatus: { $nin: ['settled', 'cancelled'] } },
  mr: { mrStatus: { $nin: ['fulfilled', 'cancelled'] } },
  issue: { issueStatus: 'draft' },
  stock: { quantity: { $gt: 0 } },
  jobCard: { jobCardStatus: { $ne: 'complete' } },
  order: { orderReceivedStatus: { $ne: 'complete' } },
  sob: { salesOrderBookingStatus: { $ne: 'complete' } },
  artWork: { artWorkStatus: { $ne: 'complete' } },
  jobSheet: { jobCardFlag: { $nin: ['true', 'done'] } },
  challan: { challanStatus: { $nin: ['received', 'closed', 'cancelled'] } },
  any: {},
};

// Stock items (Paper / InkAndChemical) are referenced by item id on purchase and stock documents
const stockItemRefs = (itemModel) => [
  { model: 'MaterialRequisition', field: 'items.item', extraFilter: OPEN.mr, numberField: 'requisitionNo' },
  { model: 'VendorRFQ', field: 'items.item', extraFilter: OPEN.rfq, numberField: 'rfqNumber' },
  { model: 'PurchaseOrder', field: 'items.item', extraFilter: OPEN.po, numberField: 'poNumber' },
  { model: 'GRN', field: 'items.item', extraFilter: OPEN.grn, numberField: 'grnNumber' },
  { model: 'MaterialIssue', field: 'items.item', extraFilter: OPEN.issue, numberField: 'issueNumber' },
  { model: 'InventoryStock', field: 'item', extraFilter: { ...OPEN.stock, itemModel }, numberField: 'itemName', label: 'stock' },
  { model: 'JobCardGenerate', field: 'shortfallItems.item', extraFilter: OPEN.jobCard, label: 'Job Card' },
];

const REFERENCES = {
  Supplier: {
    name: (d) => d.supplierName,
    refs: [
      { model: 'PurchaseOrder', field: 'supplier', extraFilter: OPEN.po, numberField: 'poNumber' },
      { model: 'VendorRFQ', field: 'suppliers.supplier', extraFilter: OPEN.rfq, numberField: 'rfqNumber' },
      { model: 'GRN', field: 'supplier', extraFilter: OPEN.grn, numberField: 'grnNumber' },
      { model: 'PurchaseReturn', field: 'supplier', extraFilter: OPEN.purchaseReturn, numberField: 'returnNumber' },
      { model: 'DebitNote', field: 'supplier', extraFilter: OPEN.debitNote, numberField: 'debitNoteNumber' },
      { model: 'InkAndChemical', field: 'supplierName', extraFilter: OPEN.any, numberField: 'materialName' },
    ],
  },
  Paper: {
    name: (d) => [d.quality, d.gsm ? `${d.gsm} GSM` : null, d.mill].filter(Boolean).join(' ') || 'This paper',
    refs: stockItemRefs('Paper'),
  },
  InkAndChemical: {
    name: (d) => d.materialName || 'This ink / chemical',
    refs: [
      ...stockItemRefs('InkAndChemical'),
      {
        model: 'JobCardGenerate',
        field: ['printingFrontSide.pantoneInkCodes', 'printingBackSide.pantoneInkCodes', 'artWorkDetails.frontPantoneInkCode', 'artWorkDetails.backPantoneInkCode'],
        extraFilter: OPEN.jobCard,
        label: 'Job Card',
      },
      {
        model: 'SalesOrderBooking',
        field: ['printingFrontSide.pantoneInkCodes', 'printingBackSide.pantoneInkCodes'],
        extraFilter: OPEN.sob,
        numberField: 'sobNo',
      },
    ],
  },
  Client: {
    name: (d) => d.clientName,
    refs: [
      { model: 'OrderReceived', field: 'client', extraFilter: OPEN.order, numberField: 'orderNo' },
      { model: 'SalesOrderBooking', field: 'client', extraFilter: OPEN.sob, numberField: 'sobNo' },
      { model: 'ArtWork', field: 'client', extraFilter: OPEN.artWork, numberField: 'artWorkNo' },
      { model: 'OffsetDie', field: 'clientName', extraFilter: OPEN.any, label: 'Offset Die' },
      { model: 'EmbossBlock', field: 'clientName', extraFilter: OPEN.any, label: 'Emboss Block' },
      { model: 'FoilsBlock', field: 'clientName', extraFilter: OPEN.any, label: 'Foils Block' },
    ],
  },
  Product: {
    name: (d) => d.productName,
    refs: [
      { model: 'OrderReceived', field: ['product', 'products'], extraFilter: OPEN.order, numberField: 'orderNo' },
      { model: 'SalesOrderBooking', field: ['product', 'products'], extraFilter: OPEN.sob, numberField: 'sobNo' },
      { model: 'ArtWork', field: 'product', extraFilter: OPEN.artWork, numberField: 'artWorkNo' },
      { model: 'JobSheetPreparation', field: 'artWorkDetails.productId', extraFilter: OPEN.jobSheet, label: 'Job Sheet' },
      { model: 'JobCardGenerate', field: 'artWorkDetails.productId', extraFilter: OPEN.jobCard, label: 'Job Card' },
    ],
  },
  Vendor: {
    name: (d) => d.vendorName,
    refs: [
      { model: 'JobWorkChallan', field: 'vendor', extraFilter: OPEN.challan, numberField: 'challanNumber' },
      { model: 'DieDrawing', field: 'vendorName', extraFilter: OPEN.any, label: 'Die Drawing' },
      { model: 'Foils', field: 'vendorName', extraFilter: OPEN.any, label: 'Foils' },
      { model: 'Emboss', field: 'vendorId', extraFilter: OPEN.any, label: 'Emboss' },
      { model: 'OffsetDie', field: 'vendorName', extraFilter: OPEN.any, label: 'Offset Die' },
      { model: 'EmbossBlock', field: 'vendorName', extraFilter: OPEN.any, label: 'Emboss Block' },
      { model: 'FoilsBlock', field: 'vendorName', extraFilter: OPEN.any, label: 'Foils Block' },
    ],
  },
};

/**
 * Refuse to delete a master record that open documents still use.
 * @param {string} modelName - key of REFERENCES (also the Mongoose model name)
 */
const assertMasterNotInUse = async (modelName, id) => {
  const config = REFERENCES[modelName];
  const doc = await mongoose.model(modelName).findOne({ _id: id, status: { $ne: 2 } }).lean();
  if (!doc) throw ApiError.notFound(`${modelName} not found`);
  await assertNotReferenced(config.name(doc) || modelName, config.refs, id);
};

module.exports = { REFERENCES, assertMasterNotInUse };
