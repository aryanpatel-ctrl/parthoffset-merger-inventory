const express = require('express');
const router = express.Router();
const salesOrderBookingController = require('../controllers/salesOrderBooking.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createSalesOrderBookingSchema, updateSalesOrderBookingSchema } = require('../validators/salesOrderBooking.validator');
const { idParamSchema } = require('../../../validators');

// Create SOB
router.post('/',
  checkPermission('salesOrderBooking_create'),
  validate(createSalesOrderBookingSchema),
  salesOrderBookingController.create
);

// Get all SOBs (with pagination)
router.get('/',
  checkPermission(['salesOrderBooking_read', 'salesOrderBookingReport_read']),
  salesOrderBookingController.getAll
);

// Get pending count (must be before /:id to avoid conflict)
router.get('/pending-count',
  checkPermission('salesOrderBooking_read'),
  salesOrderBookingController.getPendingCount
);

// Get SOBs by client (must be before /:id to avoid conflict)
router.get('/by-client/:clientId',
  checkPermission('salesOrderBooking_read'),
  salesOrderBookingController.getByClient
);

// Get SOB by OrderReceived ID (must be before /:id to avoid conflict)
router.get('/by-order/:orderReceivedId',
  checkPermission('salesOrderBooking_read'),
  salesOrderBookingController.getByOrderReceivedId
);

// Get SOB by ID
router.get('/:id',
  checkPermission('salesOrderBooking_read'),
  validateParams(idParamSchema),
  salesOrderBookingController.getById
);

// Get SOB with related records (ArtWork)
router.get('/:id/with-related',
  checkPermission('salesOrderBooking_read'),
  validateParams(idParamSchema),
  salesOrderBookingController.getWithRelated
);

// Update SOB (PUT - full update)
router.put('/:id',
  checkPermission('salesOrderBooking_update'),
  validateParams(idParamSchema),
  validate(updateSalesOrderBookingSchema),
  salesOrderBookingController.update
);

// Update SOB (PATCH - partial update)
router.patch('/:id',
  checkPermission('salesOrderBooking_update'),
  validateParams(idParamSchema),
  validate(updateSalesOrderBookingSchema),
  salesOrderBookingController.update
);

// Update Quantity of SOB
router.put('/:id/update-quantity',
  checkPermission('salesOrderBooking_update'),
  validateParams(idParamSchema),
  salesOrderBookingController.updateQuantity
);

// Delete SOB (soft delete)
router.delete('/:id',
  checkPermission('salesOrderBooking_delete'),
  validateParams(idParamSchema),
  salesOrderBookingController.delete
);

module.exports = router;
