const express = require('express');
const router = express.Router();

/**
 * Manufacturing Module Routes
 *
 * This file combines all manufacturing sub-routes into a single router
 * that is mounted at /admin/manufacturing in the main admin.routes.js
 *
 * Structure:
 * - /admin/manufacturing/job-work/*    - Job Work Challans (Outward / Inward)
 */

const jobWorkChallanRoutes = require('./jobWorkChallan.routes');

router.use('/job-work', jobWorkChallanRoutes);

module.exports = router;
