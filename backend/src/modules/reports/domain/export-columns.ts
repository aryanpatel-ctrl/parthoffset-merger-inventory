import type { RowWords } from '../../../common/display-words';

/**
 * The Excel export of every document list (GET <list>/export, with the list's own query and read right; the generic
 * exporter, integration/excel/xlsx.ts). Where the current app had a download (its report pages,
 * main:backend/modules/reports/services/reports.service.js: no rights check there) the columns, file and sheet names are
 * its own; the lists it had no download for (the inventory lists) take the columns of the current app's list screens
 * (frontend/src/modules/inventory/pages).
 * Each download is its document's list with the same query (common/list-filters.ts): fromDate / toDate, status
 * (cancelled: Cancelled Records), the ids. `field`: the list row's field holding the column (a list of values is one
 * cell, comma-separated); null: the platform keeps no such value (an empty cell). `type`: how it is written; status:
 * in the current app's words (`words`: the set of the one display-words map, common/display-words.ts; a PO sent is
 * "Sent to Vendor"). The reports' own downloads (Pending Qty, Product-Wise Progress, the stock reports) are in
 * report-exports.ts.
 */
export type ExportType = 'text' | 'number' | 'money' | 'date' | 'datetime' | 'status';
export interface ExportColumn { header: string; field: string | null; type?: ExportType; words?: RowWords }
export interface ExportSheet {
  /** The platform list it is read from */
  list: string;
  /** The current app's download route (it had no rights check), or null: the current app had no download of it */
  currentRoute: string | null;
  fileName: string;
  sheetName: string;
  columns: readonly ExportColumn[];
}

const c = (header: string, field: string | null, type?: Exclude<ExportType, 'status'>): ExportColumn => (type ? { header, field, type } : { header, field });
/** A status column: the row's value in the current app's words */
const w = (header: string, field: string, words: RowWords): ExportColumn => ({ header, field, type: 'status', words });

export const EXPORT_SHEETS = {
  orderReceived: {
    list: 'GET /admin/orders-received', currentRoute: '/admin/order-received-download/order-received', fileName: 'OrderReceivedReport.xlsx', sheetName: 'Order Received',
    columns: [c('Order No', 'number'), c('Date', 'orderDate', 'date'), c('Client', 'clientName'), c('Product', 'productName'), c('PO', 'poNo'), c('Category', 'categoryName'),
      c('Qty', 'quantity', 'number'), w('Order Received Status', 'status', 'order')],
  },
  salesOrderBooking: {
    list: 'GET /admin/sales-order-bookings', currentRoute: '/admin/sales-order-booking-report/sales-order-booking-download', fileName: 'SalesOrderBookingReport.xlsx', sheetName: 'Sales Order Booking',
    columns: [c('SOB No', 'number'), c('Order No', 'orderNumber'), c('Date', 'createdOn', 'date'), c('Client', 'clientName'), c('Product', 'productName'), c('Category', 'categoryName'),
      c('Quantity', 'quantity', 'number'), w('Sales Order Booking Status', 'status', 'sob')],
  },
  artWork: {
    list: 'GET /admin/art-work', currentRoute: '/admin/report-artwork/artwork', fileName: 'ArtWorkReport.xlsx', sheetName: 'ArtWork Report',
    columns: [c('Art Work No', 'number'), c('Sob No', 'sobNumber'), c('Date', 'createdOn', 'date'), c('Client', 'clientName'), c('Product', 'productName'), c('Category', 'categoryName'),
      c('Quantity', 'quantity', 'number'), w('Art Work Status', 'status', 'artwork')],
  },
  foils: {
    list: 'GET /admin/process-steps?kind=foils', currentRoute: '/admin/report-foils/foils', fileName: 'FoilsReport.xlsx', sheetName: 'Foils Report',
    // The old team's Foils Report columns (TEAM 2026-12-21): Job Card No, SOB ID, Reference ID, PO No, Date, Product, Status
    columns: [c('Job Card No', 'sheetNumber'), c('SOB ID', 'sobNumbers'), c('Reference ID', 'referenceIds'), c('PO No', 'poNumbers'), c('Date', 'createdOn', 'date'),
      c('Product', 'productNames'), w('Foils Status', 'status', 'processStepReport')],
  },
  emboss: {
    list: 'GET /admin/process-steps?kind=emboss', currentRoute: '/admin/report-emboss/emboss', fileName: 'EmbossReport.xlsx', sheetName: 'Emboss Report',
    // The old team's Emboss Report columns (TEAM 2026-12-21): Job Card No, SOB ID, Reference ID, PO No, Date, Product, Status
    columns: [c('Job Card No', 'sheetNumber'), c('SOB ID', 'sobNumbers'), c('Reference ID', 'referenceIds'), c('PO No', 'poNumbers'), c('Date', 'createdOn', 'date'),
      c('Product', 'productNames'), w('Emboss Status', 'status', 'processStepReport')],
  },
  dieDrawing: {
    list: 'GET /admin/process-steps?kind=die_drawing (sentFrom / sentTo: the sending date)', currentRoute: '/admin/report-die-drawing/die-drawing', fileName: 'DieDrawingReport.xlsx', sheetName: 'Die Drawing Report',
    // Type: the die drawing's type, auto or manual (the current app's die drawing mode; owner decision 2026-10-31)
    columns: [c('Reference ID', 'referenceIds'), c('Job Card No', 'sheetNumber'), c('Paper Size', 'jobSize'), c('Sent Date', 'firstSentOn', 'date'), c('Approval Date', 'approvedOn', 'date'),
      w('Type', 'drawingType', 'dieDrawingType'), w('Status', 'status', 'processStepReport')],
  },
  printingPlate: {
    list: 'GET /admin/process-steps?kind=printing_plate', currentRoute: '/admin/report-printing-plate/printing-plate', fileName: 'PrintingPlateReport.xlsx', sheetName: 'Printing Plate Report',
    columns: [c('Job Card No', 'sheetNumber'), c('Printing Plate Created Date', 'createdOn', 'date'), c('Plate Size', 'plateSize'), c('Extra Plate Qty', 'extraPlates', 'number'),
      c('Total Plate Count', 'totalPlates', 'number'), c('Front Colors', 'frontColours'), c('Back Colors', 'backColours'), c('Extra Plate Reason', 'extraReasons'), w('Status', 'status', 'processStepReport')],
  },
  coatingPlate: {
    list: 'GET /admin/process-steps?kind=coating_plate', currentRoute: '/admin/report-coating-plate/coating-plate', fileName: 'CoatingPlateReport.xlsx', sheetName: 'Coating Plate Report',
    columns: [c('Job Card No', 'sheetNumber'), c('Coating Plate Created Date', 'createdOn', 'date'), c('Plate Size', 'plateSize'), c('Extra Plate Qty', 'extraPlates', 'number'),
      c('Total Plate Count', 'totalPlates', 'number'), c('Color', 'colour'), c('Extra Plate Reason', 'extraReasons'), w('Status', 'status', 'processStepReport')],
  },
  /** The process steps of several kinds at once (no ?kind): the current app had one download per kind, above */
  processSteps: {
    list: 'GET /admin/process-steps', currentRoute: null, fileName: 'ProcessStepsReport.xlsx', sheetName: 'Process Steps',
    columns: [c('Number', 'number'), c('Process', 'kindLabel'), c('Job Card No', 'sheetNumber'), c('Art Work No', 'artworkNumber'), c('Vendor', 'supplierName'),
      c('Date', 'createdOn', 'date'), w('Status', 'status', 'processStep')],
  },
  jobSheet: {
    list: 'GET /admin/job-sheets', currentRoute: '/admin/report-jobsheet/job-sheet', fileName: 'JobSheetReport.xlsx', sheetName: 'Job Sheet Report',
    columns: [c('Job Card No', 'number'), c('Date', 'createdOn', 'date'), c('Product Name', 'productNames'), c('Art Work No', 'artworkNumbers'), c('Sob Id', 'sobNumbers'), c('Artwork Status', 'artworkStatus'),
      w('Job Sheet Status', 'status', 'jobSheet'), c('Job Card Flag', 'jobCardFlag')],
  },
  jobCard: {
    list: 'GET /admin/job-cards', currentRoute: '/admin/report-jobcard/job-card', fileName: 'JobCardReport.xlsx', sheetName: 'Job Card Report',
    columns: [c('Job Card No', 'number'), c('Created Date', 'createdOn', 'date'), c('Sob No', 'sobNumbers'), c('Reference ID', 'referenceIds'), c('Category', 'categoryNames'),
      c('Paper Type', 'paperName'), c('GSM', 'gsms'), w('Status', 'status', 'jobCard')],
  },
  materialRequisition: {
    list: 'GET /admin/material-requisitions', currentRoute: null, fileName: 'MaterialRequisitionReport.xlsx', sheetName: 'Material Requisition',
    columns: [c('MR number', 'number'), c('Job Card', 'jobNumber'), c('SOB No.', 'sobNumbers'), c('Department', 'departmentName'), c('Customer', 'customers'), c('Items', 'items', 'number'),
      c('Urgency', 'urgencyLabel'), w('Status', 'stage', 'mr'), c('Required by', 'requiredBy', 'date')],
  },
  rfq: {
    list: 'GET /admin/rfqs', currentRoute: null, fileName: 'VendorRFQReport.xlsx', sheetName: 'Vendor RFQ',
    columns: [c('RFQ Number', 'number'), c('MR No.', 'mrNumbers'), w('Item type', 'itemTypes', 'itemType'), c('Items', 'items', 'number'), c('Suppliers', 'suppliers', 'number'),
      c('Quotes', 'quotes', 'number'), c('Deadline', 'quoteDeadline', 'date'), w('Status', 'status', 'rfqProgress')],
  },
  /** The approved MR lines waiting to be bought (the current RFQ list's "Waiting to buy" rows, one per MR line) */
  waitingToBuy: {
    list: 'GET /admin/rfqs/waiting-to-buy', currentRoute: null, fileName: 'WaitingToBuyReport.xlsx', sheetName: 'Waiting to buy',
    columns: [c('MR No.', 'mrNumber'), c('Line', 'lineNo', 'number'), c('Item', 'itemName'), c('Specification', 'specification'), c('Item type', 'itemTypeLabel'), c('To buy', 'toBuy', 'number'),
      c('Unit', 'uom'), c('Required by', 'requiredBy', 'date'), c('Urgency', 'urgencyLabel'), c('Department', 'departmentName'), c('Job Card', 'jobNumber'), c('Waiting since', 'waitingSince', 'date'),
      c('Last bought from', 'lastSupplierName'), c('Last rate', 'lastRate', 'money'), c('Plant', 'plantName')],
  },
  quotationReview: {
    list: 'GET /admin/quotation-reviews', currentRoute: null, fileName: 'QuotationReviewReport.xlsx', sheetName: 'Quotation Review',
    columns: [c('CS no.', 'number'), c('RFQ', 'rfqNumber'), c('MR(s)', 'mrNumbers'), c('Sent by', 'sentByName'), c('Sent on', 'sentAt', 'datetime'), c('Suppliers', 'suppliers', 'number'),
      c('Lowest total', 'lowestTotal', 'money'), c('Selected supplier(s)', 'selectedSuppliers'), c('PO(s)', 'poNumbers'), w('Status', 'stage', 'quotationReview')],
  },
  purchaseOrder: {
    list: 'GET /admin/purchase-orders', currentRoute: null, fileName: 'PurchaseOrderReport.xlsx', sheetName: 'Purchase Order',
    columns: [c('PO Number', 'label'), c('Supplier', 'supplierName'), c('Supplier GST', 'supplierGstin'), c('MR Reference', 'mrNumbers'), c('RFQ / Source', 'rfqOrSource'),
      c('Items', 'items', 'number'), c('Total Amount', 'totalAmount', 'money'), w('Status', 'stage', 'po'), c('Expected Date', 'deliveryDate', 'date')],
  },
  grn: {
    list: 'GET /admin/grns', currentRoute: null, fileName: 'GRNReport.xlsx', sheetName: 'GRN',
    columns: [c('GRN Number', 'number'), c('PO Reference', 'poNumber'), c('Supplier', 'supplierName'), c('Receipt Date', 'receiptDate', 'date'), c('Items', 'items', 'number'),
      w('Status', 'status', 'grn')],
  },
  purchaseReturn: {
    list: 'GET /admin/purchase-returns', currentRoute: null, fileName: 'PurchaseReturnReport.xlsx', sheetName: 'Purchase Return',
    columns: [c('Return', 'number'), c('Supplier', 'supplierName'), c('GRN', 'grnNumber'), c('PO', 'poNumber'), c('Rejected', 'rejected', 'number'), c('Value', 'totalAmount', 'money'),
      w('Decision', 'decision', 'returnDecision'), c('Date', 'createdOn', 'date'), w('Status', 'status', 'purchaseReturn')],
  },
  debitNote: {
    list: 'GET /admin/debit-notes', currentRoute: null, fileName: 'DebitNoteReport.xlsx', sheetName: 'Debit Note',
    columns: [c('Debit Note #', 'number'), c('Purchase Return', 'returnNumber'), c('Supplier', 'supplierName'), c('Date', 'createdOn', 'date'), c('Total Amount', 'totalAmount', 'money'),
      c('Settled', 'settledAmount', 'money'), w('Status', 'status', 'debitNote')],
  },
  stockAdjustment: {
    list: 'GET /admin/stock-adjustments', currentRoute: null, fileName: 'StockAdjustmentReport.xlsx', sheetName: 'Stock Adjustment',
    columns: [c('Adjustment No.', 'number'), w('Type', 'adjustmentType', 'adjustmentType'), c('Reason', 'reasonLabel'), c('Items', 'items', 'number'), c('Adjustment Date', 'postingDate', 'date'),
      c('Audit Reference', 'countNumber'), w('Status', 'status', 'stockAdjustment')],
  },
  stockCount: {
    list: 'GET /admin/stock-counts', currentRoute: null, fileName: 'InventoryAuditReport.xlsx', sheetName: 'Inventory Audit',
    columns: [c('Audit No.', 'number'), c('Title', 'title'), c('Type', 'typeLabel'), c('Audit Date', 'countDate', 'date'), c('Lots', 'lines', 'number'), c('Counted', 'counted', 'number'),
      c('Adjustment', 'adjustmentNumber'), w('Status', 'status', 'stockCount')],
  },
} as const satisfies Record<string, ExportSheet>;

export type ExportSheetKey = keyof typeof EXPORT_SHEETS;
