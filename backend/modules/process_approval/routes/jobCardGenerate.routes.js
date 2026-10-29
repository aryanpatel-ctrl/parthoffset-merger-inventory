const express = require('express');
const router = express.Router();
const jobCardGenerateController = require('../controllers/jobCardGenerate.controller');
const { checkPermission } = require('../../../middlewares/permission.middleware');
const { validate, validateParams } = require('../../../core/middlewares/validate.middleware');
const {
  createJobCardGenerateSchema,
  updateJobCardGenerateSchema,
  verifyStockSchema,
  autoVerifyStockSchema,
} = require('../validators/jobCardGenerate.validator');
const { idParamSchema } = require('../../../validators');

router.post('/',
  checkPermission('jobcardgenerate_create'),
  validate(createJobCardGenerateSchema),
  jobCardGenerateController.create
);

// Get job cards for dropdown (active job cards only)
router.get('/dropdown',
  checkPermission('authenticated'),
  jobCardGenerateController.getDropdown
);

// Get stock status counts for dashboard stats
router.get('/stock-stats',
  checkPermission('jobcardgenerate_read'),
  jobCardGenerateController.getStockStats
);

router.get('/',
  checkPermission('jobcardgenerate_read'),
  jobCardGenerateController.getAll
);

router.get('/:id',
  checkPermission('jobcardgenerate_read'),
  validateParams(idParamSchema),
  jobCardGenerateController.getById
);

router.put('/:id',
  checkPermission('jobcardgenerate_update'),
  validateParams(idParamSchema),
  validate(updateJobCardGenerateSchema),
  jobCardGenerateController.update
);

router.patch('/:id',
  checkPermission('jobcardgenerate_update'),
  validateParams(idParamSchema),
  validate(updateJobCardGenerateSchema),
  jobCardGenerateController.update
);

router.delete('/:id',
  checkPermission('jobcardgenerate_delete'),
  validateParams(idParamSchema),
  jobCardGenerateController.delete
);

// Verify stock for a job card (Store Manager action) - Manual
router.put('/:id/verify-stock',
  checkPermission('jobcardgenerate_stock_update'),
  validateParams(idParamSchema),
  validate(verifyStockSchema),
  jobCardGenerateController.verifyStock
);

// Auto-verify stock for a job card - Checks actual InventoryStock
router.put('/:id/auto-verify-stock',
  checkPermission('jobcardgenerate_stock_update'),
  validateParams(idParamSchema),
  validate(autoVerifyStockSchema),
  jobCardGenerateController.autoVerifyStock
);

// Mark the job card complete (only from Stock Available; runs once)
router.put('/:id/complete',
  checkPermission('jobcardgenerate_update'),
  validateParams(idParamSchema),
  jobCardGenerateController.complete
);

// Get full details of a job card including all related documents
// MRs, POs, GRNs, Material Issues, Financials, Progress
router.get('/:id/full-details',
  checkPermission('jobcardgenerate_read'),
  validateParams(idParamSchema),
  jobCardGenerateController.getFullDetails
);

// Download Product-wise Process Data
router.get('/:id/download-product-process',
  checkPermission('jobcardgenerate_read'),
  validateParams(idParamSchema),
  jobCardGenerateController.downloadProductProcess
);

module.exports = router;
