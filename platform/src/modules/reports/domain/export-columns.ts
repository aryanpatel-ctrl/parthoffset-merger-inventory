/**
 * The current app's report downloads (backend/modules/reports/services/reports.service.js), for the generic Excel
 * exporter (outside-world track; the lead wires it to the lists after merge). Each download is now its document's
 * list with the same query (common/list-filters.ts): fromDate / toDate and status (cancelled: Cancelled Records).
 * `field`: the list row's field holding the column; null where the list does not return it yet (the exporter, or the
 * list, adds it then). Pending Qty's columns are in pending-rules.ts (PENDING_COLUMNS, HISTORY_COLUMNS).
 */
export interface ExportColumn { header: string; field: string | null }
export interface ExportSheet {
  /** The platform list it is read from */
  list: string;
  /** The current app's download route (it had no rights check) and file name */
  currentRoute: string;
  fileName: string;
  sheetName: string;
  columns: ExportColumn[];
}

const c = (header: string, field: string | null): ExportColumn => ({ header, field });

export const EXPORT_SHEETS: Record<string, ExportSheet> = {
  orderReceived: {
    list: 'GET /admin/orders-received', currentRoute: '/admin/order-received-download/order-received', fileName: 'OrderReceivedReport.xlsx', sheetName: 'Order Received',
    columns: [c('Order No', 'number'), c('Date', 'orderDate'), c('Client', 'clientName'), c('Product', 'productName'), c('PO', 'poNo'), c('Category', null), c('Qty', 'quantity'), c('Order Received Status', 'status')],
  },
  salesOrderBooking: {
    list: 'GET /admin/sales-order-bookings', currentRoute: '/admin/sales-order-booking-report/sales-order-booking-download', fileName: 'SalesOrderBookingReport.xlsx', sheetName: 'Sales Order Booking',
    columns: [c('SOB No', 'number'), c('Order No', 'orderNumber'), c('Date', null), c('Client', 'clientName'), c('Product', 'productName'), c('Category', null), c('Quantity', 'quantity'), c('Sales Order Booking Status', 'status')],
  },
  artWork: {
    list: 'GET /admin/art-work', currentRoute: '/admin/report-artwork/artwork', fileName: 'ArtWorkReport.xlsx', sheetName: 'ArtWork Report',
    columns: [c('Art Work No', 'number'), c('Sob No', 'sobNumber'), c('Date', 'createdAt'), c('Client', 'clientName'), c('Product', 'productName'), c('Category', null), c('Quantity', 'quantity'), c('Art Work Status', 'status')],
  },
  foils: {
    list: 'GET /admin/process-steps?kind=foils', currentRoute: '/admin/report-foils/foils', fileName: 'FoilsReport.xlsx', sheetName: 'Foils Report',
    columns: [c('Reference ID', null), c('Art Work No', 'artworkNumber'), c('Job Card No', 'sheetNumber'), c('PO No', null), c('Date', 'createdAt'), c('Product', null), c('Foils Status', 'status')],
  },
  emboss: {
    list: 'GET /admin/process-steps?kind=emboss', currentRoute: '/admin/report-emboss/emboss', fileName: 'EmbossReport.xlsx', sheetName: 'Emboss Report',
    columns: [c('Reference ID', null), c('Art Work No', 'artworkNumber'), c('Job Card No', 'sheetNumber'), c('PO No', null), c('Date', 'createdAt'), c('Product', null), c('Emboss Status', 'status')],
  },
  dieDrawing: {
    list: 'GET /admin/process-steps?kind=die_drawing (sentFrom / sentTo: the sending date)', currentRoute: '/admin/report-die-drawing/die-drawing', fileName: 'DieDrawingReport.xlsx', sheetName: 'Die Drawing Report',
    columns: [c('Reference ID', null), c('Job Card No', 'sheetNumber'), c('Paper Size', null), c('Sent Date', null), c('Approval Date', null), c('Type', null), c('Status', 'status')],
  },
  printingPlate: {
    list: 'GET /admin/process-steps?kind=printing_plate', currentRoute: '/admin/report-printing-plate/printing-plate', fileName: 'PrintingPlateReport.xlsx', sheetName: 'Printing Plate Report',
    columns: [c('Job Card No', 'sheetNumber'), c('Printing Plate Created Date', 'createdAt'), c('Plate Size', null), c('Extra Plate Qty', null), c('Total Plate Count', null), c('Front Colors', null),
      c('Back Colors', null), c('Extra Plate Reason', null), c('Status', 'status')],
  },
  coatingPlate: {
    list: 'GET /admin/process-steps?kind=coating_plate', currentRoute: '/admin/report-coating-plate/coating-plate', fileName: 'CoatingPlateReport.xlsx', sheetName: 'Coating Plate Report',
    columns: [c('Job Card No', 'sheetNumber'), c('Coating Plate Created Date', 'createdAt'), c('Plate Size', null), c('Extra Plate Qty', null), c('Total Plate Count', null), c('Color', null),
      c('Extra Plate Reason', null), c('Status', 'status')],
  },
  jobSheet: {
    list: 'GET /admin/job-sheets', currentRoute: '/admin/report-jobsheet/job-sheet', fileName: 'JobSheetReport.xlsx', sheetName: 'Job Sheet Report',
    columns: [c('Job Card No', 'number'), c('Date', 'createdAt'), c('Art Work No', null), c('Sob Id', null), c('Artwork Status', null), c('Job Sheet Status', 'status'), c('Job Card Flag', null)],
  },
  jobCard: {
    list: 'GET /admin/job-cards', currentRoute: '/admin/report-jobcard/job-card', fileName: 'JobCardReport.xlsx', sheetName: 'Job Card Report',
    columns: [c('Job Card No', 'number'), c('Created Date', 'createdAt'), c('Sob No', null), c('Reference ID', null), c('Category', null), c('Paper Type', 'paperName'), c('GSM', null), c('Status', 'status')],
  },
};
