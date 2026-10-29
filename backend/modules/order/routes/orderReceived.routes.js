const express = require('express');
const router = express.Router();
const orderReceivedController = require('../controllers/orderReceived.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const { createOrderReceivedSchema, updateOrderReceivedSchema } = require('../validators/orderReceived.validator');
const { idParamSchema } = require('../../../validators');

// Create order
router.post('/',
  checkPermission('orderreceivedreport_create'),
  validate(createOrderReceivedSchema),
  orderReceivedController.create
);

// Get all orders (with pagination)
router.get('/',
  checkPermission(['orderreceivedreport_read']),
  orderReceivedController.getAll
);

// Get pending count (must be before /:id to avoid conflict)
router.get('/pending-count',
  checkPermission('orderreceivedreport_read'),
  orderReceivedController.getPendingCount
);

// Get orders by client (must be before /:id to avoid conflict)
router.get('/by-client/:clientId',
  checkPermission('orderreceivedreport_read'),
  orderReceivedController.getByClient
);

// Get order by ID
router.get('/:id',
  checkPermission('orderreceivedreport_read'),
  validateParams(idParamSchema),
  orderReceivedController.getById
);

// Update order (PUT - full update)
router.put('/:id',
  checkPermission('orderreceivedreport_update'),
  validateParams(idParamSchema),
  validate(updateOrderReceivedSchema),
  orderReceivedController.update
);

// Update order (PATCH - partial update)
router.patch('/:id',
  checkPermission('orderreceivedreport_update'),
  validateParams(idParamSchema),
  validate(updateOrderReceivedSchema),
  orderReceivedController.update
);

// Delete order (soft delete)
router.delete('/:id',
  checkPermission('orderreceivedreport_delete'),
  validateParams(idParamSchema),
  orderReceivedController.delete
);

module.exports = router;
