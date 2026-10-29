const express = require('express');
const router = express.Router();
const reportsController = require('../controllers/reports.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');

// Order Received Report
router.get('/order-received',
  checkPermission(['orderReceived_read', 'orderreceivedreport_read']),
  reportsController.orderReceivedReport
);

// Sales Order Booking Report
router.get('/sales-order-booking',
  checkPermission(['salesOrderBooking_read', 'salesOrderBookingReport_read']),
  reportsController.salesOrderBookingReport
);

// ArtWork Report
router.get('/artwork',
  checkPermission(['artWork_read', 'artWorkReport_read']),
  reportsController.artWorkReport
);

// Foils Report
router.get('/foils',
  checkPermission(['foils_read', 'foilsReport_read']),
  reportsController.foilsReport
);

// Emboss Report
router.get('/emboss',
  checkPermission(['emboss_read', 'embossReport_read']),
  reportsController.embossReport
);

// Die Drawing Report
router.get('/die-drawing',
  checkPermission(['dieDrawing_read', 'dieDrawingReport_read']),
  reportsController.dieDrawingReport
);

// Printing Plate Report
router.get('/printing-plate',
  checkPermission(['printingPlate_read', 'printingPlateReport_read']),
  reportsController.printingPlateReport
);

// Coating Plate Report
router.get('/coating-plate',
  checkPermission(['coatingPlate_read', 'coatingPlateReport_read']),
  reportsController.coatingPlateReport
);

// Job Sheet Report
router.get('/job-sheet',
  checkPermission(['jobSheetPreparation_read', 'jobSheetPreparationReport_read']),
  reportsController.jobSheetReport
);

// Job Card Scheduling Report
router.get('/job-card',
  checkPermission(['jobcardgenerate_read', 'jobcardgeneratereport_read']),
  reportsController.jobCardReport
);

// Pending Quantity Report - Paginated list
router.get('/pending-qty',
  checkPermission(['artWork_read', 'pendingQty_read', 'pendingQtyReportUpdated_read']),
  reportsController.pendingQtyList
);

// Pending Quantity Report - Excel download
router.get('/pending-qty/download',
  checkPermission(['artWork_read', 'pendingQty_read', 'pendingQtyReportUpdated_read']),
  reportsController.pendingQtyDownload
);


module.exports = router;
