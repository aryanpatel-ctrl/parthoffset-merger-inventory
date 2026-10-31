/**
 * The Excel export of every document list (GET <list>/export, with the list's own query and read right; the generic
 * exporter, integration/excel/xlsx.ts). Where the current app had a download (its report pages,
 * backend/modules/reports/services/reports.service.js: no rights check there) the columns, file and sheet names are
 * its own; the lists it had no download for (the inventory lists) take the columns of the current app's list screens
 * (frontend/src/modules/inventory/pages).
 * Each download is its document's list with the same query (common/list-filters.ts): fromDate / toDate, status
 * (cancelled: Cancelled Records), the ids. `field`: the list row's field holding the column (a list of values is one
 * cell, comma-separated); null: the platform keeps no such value (an empty cell). `type`: how it is written; status:
 * the current download's words (pending_approval → Pending Approval). Pending Qty's columns are in pending-rules.ts.
 */
export type ExportType = 'text' | 'number' | 'money' | 'date' | 'datetime' | 'status';
export interface ExportColumn { header: string; field: string | null; type?: ExportType }
export interface ExportSheet {
  /** The platform list it is read from */
  list: string;
  /** The current app's download route (it had no rights check), or null: the current app had no download of it */
  currentRoute: string | null;
  fileName: string;
  sheetName: string;
  columns: readonly ExportColumn[];
}

const c = (header: string, field: string | null, type?: ExportType): ExportColumn => (type ? { header, field, type } : { header, field });

/** A status as the current downloads wrote it: each word capitalised (approval_pending → Approval Pending) */
export const displayStatus = (value: unknown): string => (typeof value === 'string' && value.trim()
  ? value.trim().split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ')
  : '');

export const EXPORT_SHEETS = {
  orderReceived: {
    list: 'GET /admin/orders-received', currentRoute: '/admin/order-received-download/order-received', fileName: 'OrderReceivedReport.xlsx', sheetName: 'Order Received',
    columns: [c('Order No', 'number'), c('Date', 'orderDate', 'date'), c('Client', 'clientName'), c('Product', 'productName'), c('PO', 'poNo'), c('Category', 'categoryName'),
      c('Qty', 'quantity', 'number'), c('Order Received Status', 'status', 'status')],
  },
  salesOrderBooking: {
    list: 'GET /admin/sales-order-bookings', currentRoute: '/admin/sales-order-booking-report/sales-order-booking-download', fileName: 'SalesOrderBookingReport.xlsx', sheetName: 'Sales Order Booking',
    columns: [c('SOB No', 'number'), c('Order No', 'orderNumber'), c('Date', 'createdOn', 'date'), c('Client', 'clientName'), c('Product', 'productName'), c('Category', 'categoryName'),
      c('Quantity', 'quantity', 'number'), c('Sales Order Booking Status', 'status', 'status')],
  },
  artWork: {
    list: 'GET /admin/art-work', currentRoute: '/admin/report-artwork/artwork', fileName: 'ArtWorkReport.xlsx', sheetName: 'ArtWork Report',
    columns: [c('Art Work No', 'number'), c('Sob No', 'sobNumber'), c('Date', 'createdOn', 'date'), c('Client', 'clientName'), c('Product', 'productName'), c('Category', 'categoryName'),
      c('Quantity', 'quantity', 'number'), c('Art Work Status', 'status', 'status')],
  },
  foils: {
    list: 'GET /admin/process-steps?kind=foils', currentRoute: '/admin/report-foils/foils', fileName: 'FoilsReport.xlsx', sheetName: 'Foils Report',
    columns: [c('Reference ID', 'referenceIds'), c('Art Work No', 'artworkNumber'), c('Job Card No', 'sheetNumber'), c('PO No', 'poNumbers'), c('Date', 'createdOn', 'date'),
      c('Product', 'productNames'), c('Foils Status', 'status', 'status')],
  },
  emboss: {
    list: 'GET /admin/process-steps?kind=emboss', currentRoute: '/admin/report-emboss/emboss', fileName: 'EmbossReport.xlsx', sheetName: 'Emboss Report',
    columns: [c('Reference ID', 'referenceIds'), c('Art Work No', 'artworkNumber'), c('Job Card No', 'sheetNumber'), c('PO No', 'poNumbers'), c('Date', 'createdOn', 'date'),
      c('Product', 'productNames'), c('Emboss Status', 'status', 'status')],
  },
  dieDrawing: {
    list: 'GET /admin/process-steps?kind=die_drawing (sentFrom / sentTo: the sending date)', currentRoute: '/admin/report-die-drawing/die-drawing', fileName: 'DieDrawingReport.xlsx', sheetName: 'Die Drawing Report',
    // Type: the current app's die drawing mode (auto / manual), which the platform does not keep
    columns: [c('Reference ID', 'referenceIds'), c('Job Card No', 'sheetNumber'), c('Paper Size', 'jobSize'), c('Sent Date', 'firstSentOn', 'date'), c('Approval Date', 'approvedOn', 'date'),
      c('Type', null), c('Status', 'status', 'status')],
  },
  printingPlate: {
    list: 'GET /admin/process-steps?kind=printing_plate', currentRoute: '/admin/report-printing-plate/printing-plate', fileName: 'PrintingPlateReport.xlsx', sheetName: 'Printing Plate Report',
    columns: [c('Job Card No', 'sheetNumber'), c('Printing Plate Created Date', 'createdOn', 'date'), c('Plate Size', 'plateSize'), c('Extra Plate Qty', 'extraPlates', 'number'),
      c('Total Plate Count', 'totalPlates', 'number'), c('Front Colors', 'frontColours'), c('Back Colors', 'backColours'), c('Extra Plate Reason', 'extraReasons'), c('Status', 'status', 'status')],
  },
  coatingPlate: {
    list: 'GET /admin/process-steps?kind=coating_plate', currentRoute: '/admin/report-coating-plate/coating-plate', fileName: 'CoatingPlateReport.xlsx', sheetName: 'Coating Plate Report',
    columns: [c('Job Card No', 'sheetNumber'), c('Coating Plate Created Date', 'createdOn', 'date'), c('Plate Size', 'plateSize'), c('Extra Plate Qty', 'extraPlates', 'number'),
      c('Total Plate Count', 'totalPlates', 'number'), c('Color', 'colour'), c('Extra Plate Reason', 'extraReasons'), c('Status', 'status', 'status')],
  },
  /** The process steps of several kinds at once (no ?kind): the current app had one download per kind, above */
  processSteps: {
    list: 'GET /admin/process-steps', currentRoute: null, fileName: 'ProcessStepsReport.xlsx', sheetName: 'Process Steps',
    columns: [c('Number', 'number'), c('Process', 'kindLabel'), c('Job Card No', 'sheetNumber'), c('Art Work No', 'artworkNumber'), c('Vendor', 'supplierName'),
      c('Date', 'createdOn', 'date'), c('Status', 'status', 'status')],
  },
  jobSheet: {
    list: 'GET /admin/job-sheets', currentRoute: '/admin/report-jobsheet/job-sheet', fileName: 'JobSheetReport.xlsx', sheetName: 'Job Sheet Report',
    columns: [c('Job Card No', 'number'), c('Date', 'createdOn', 'date'), c('Art Work No', 'artworkNumbers'), c('Sob Id', 'sobNumbers'), c('Artwork Status', 'artworkStatus'),
      c('Job Sheet Status', 'status', 'status'), c('Job Card Flag', 'jobCardFlag')],
  },
  jobCard: {
    list: 'GET /admin/job-cards', currentRoute: '/admin/report-jobcard/job-card', fileName: 'JobCardReport.xlsx', sheetName: 'Job Card Report',
    columns: [c('Job Card No', 'number'), c('Created Date', 'createdOn', 'date'), c('Sob No', 'sobNumbers'), c('Reference ID', 'referenceIds'), c('Category', 'categoryNames'),
      c('Paper Type', 'paperName'), c('GSM', 'gsms'), c('Status', 'status', 'status')],
  },
  materialRequisition: {
    list: 'GET /admin/material-requisitions', currentRoute: null, fileName: 'MaterialRequisitionReport.xlsx', sheetName: 'Material Requisition',
    columns: [c('MR number', 'number'), c('Job Card', 'jobNumber'), c('SOB No.', 'sobNumbers'), c('Department', 'departmentName'), c('Customer', 'customers'), c('Items', 'items', 'number'),
      c('Urgency', 'urgencyLabel'), c('Status', 'stage', 'status'), c('Required by', 'requiredBy', 'date')],
  },
  rfq: {
    list: 'GET /admin/rfqs', currentRoute: null, fileName: 'VendorRFQReport.xlsx', sheetName: 'Vendor RFQ',
    columns: [c('RFQ Number', 'number'), c('MR No.', 'mrNumbers'), c('Item type', 'itemTypeLabels'), c('Items', 'items', 'number'), c('Suppliers', 'suppliers', 'number'),
      c('Quotes', 'quotes', 'number'), c('Deadline', 'quoteDeadline', 'date'), c('Status', 'status', 'status')],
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
      c('Lowest total', 'lowestTotal', 'money'), c('Selected supplier(s)', 'selectedSuppliers'), c('PO(s)', 'poNumbers'), c('Status', 'stage', 'status')],
  },
  purchaseOrder: {
    list: 'GET /admin/purchase-orders', currentRoute: null, fileName: 'PurchaseOrderReport.xlsx', sheetName: 'Purchase Order',
    columns: [c('PO Number', 'label'), c('Supplier', 'supplierName'), c('Supplier GST', 'supplierGstin'), c('MR Reference', 'mrNumbers'), c('RFQ / Source', 'rfqOrSource'),
      c('Items', 'items', 'number'), c('Total Amount', 'totalAmount', 'money'), c('Status', 'stage', 'status'), c('Expected Date', 'deliveryDate', 'date')],
  },
  grn: {
    list: 'GET /admin/grns', currentRoute: null, fileName: 'GRNReport.xlsx', sheetName: 'GRN',
    columns: [c('GRN Number', 'number'), c('PO Reference', 'poNumber'), c('Supplier', 'supplierName'), c('Receipt Date', 'receiptDate', 'date'), c('Items', 'items', 'number'),
      c('Status', 'status', 'status')],
  },
  purchaseReturn: {
    list: 'GET /admin/purchase-returns', currentRoute: null, fileName: 'PurchaseReturnReport.xlsx', sheetName: 'Purchase Return',
    columns: [c('Return', 'number'), c('Supplier', 'supplierName'), c('GRN', 'grnNumber'), c('PO', 'poNumber'), c('Rejected', 'rejected', 'number'), c('Value', 'totalAmount', 'money'),
      c('Decision', 'decision', 'status'), c('Date', 'createdOn', 'date'), c('Status', 'status', 'status')],
  },
  debitNote: {
    list: 'GET /admin/debit-notes', currentRoute: null, fileName: 'DebitNoteReport.xlsx', sheetName: 'Debit Note',
    columns: [c('Debit Note #', 'number'), c('Purchase Return', 'returnNumber'), c('Supplier', 'supplierName'), c('Date', 'createdOn', 'date'), c('Total Amount', 'totalAmount', 'money'),
      c('Settled', 'settledAmount', 'money'), c('Status', 'status', 'status')],
  },
  stockAdjustment: {
    list: 'GET /admin/stock-adjustments', currentRoute: null, fileName: 'StockAdjustmentReport.xlsx', sheetName: 'Stock Adjustment',
    columns: [c('Adjustment No.', 'number'), c('Type', 'typeLabel'), c('Reason', 'reasonLabel'), c('Items', 'items', 'number'), c('Adjustment Date', 'postingDate', 'date'),
      c('Audit Reference', 'countNumber'), c('Status', 'status', 'status')],
  },
  stockCount: {
    list: 'GET /admin/stock-counts', currentRoute: null, fileName: 'InventoryAuditReport.xlsx', sheetName: 'Inventory Audit',
    columns: [c('Audit No.', 'number'), c('Title', 'title'), c('Type', 'typeLabel'), c('Audit Date', 'countDate', 'date'), c('Lots', 'lines', 'number'), c('Counted', 'counted', 'number'),
      c('Adjustment', 'adjustmentNumber'), c('Status', 'status', 'status')],
  },
} as const satisfies Record<string, ExportSheet>;

export type ExportSheetKey = keyof typeof EXPORT_SHEETS;
