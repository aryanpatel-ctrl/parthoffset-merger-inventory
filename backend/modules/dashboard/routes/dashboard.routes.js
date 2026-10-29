const express = require('express');
const router = express.Router();
const dashboardController = require('../controllers/dashboard.controller');

// No specific permission required for dashboard stats (uses authenticated user)
router.get('/process-approval-stats', dashboardController.getProcessApprovalStats);
router.get('/summary-counts', dashboardController.getSummaryCounts);
router.get('/chart-stats', dashboardController.getChartStats);
// Every number and chart on the main dashboard in one call
router.get('/summary', dashboardController.getSummary);

module.exports = router;
