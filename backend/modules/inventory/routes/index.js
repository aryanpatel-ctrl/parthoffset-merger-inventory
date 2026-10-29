const express = require('express');
const router = express.Router();

/**
 * Inventory Module Routes
 *
 * This file combines all inventory sub-routes into a single router
 * that is mounted at /admin/inventory in the main admin.routes.js
 *
 * Structure:
 * - /admin/inventory/locations/*       - Location management
 * - /admin/inventory/stock/*           - Stock management
 * - /admin/inventory/settings/*        - Settings management
 * - /admin/inventory/material-requisition/*  - Material Requisition (MR)
 * - /admin/inventory/purchase-order/*  - Purchase Orders (PO)
 * - /admin/inventory/grn/*             - Goods Receipt Notes (GRN)
 * - /admin/inventory/material-issue/*  - Material Issue
 * - /admin/inventory/adjustments/*     - Stock Adjustments
 * - /admin/inventory/audits/*          - Inventory Audits
 * - /admin/inventory/rfq/*             - Vendor RFQ
 * - /admin/inventory/quotation-review/* - Quotation Review (comparative statement, CS)
 * - /admin/inventory/reports/*         - Inventory Reports
 * - /admin/inventory/dashboard/*       - Dashboard APIs
 * - /admin/inventory/reorder/*         - Reorder levels, Low stock, projected stock
 */

// Phase 1: Foundation
const locationRoutes = require('./location.routes');
const stockRoutes = require('./stock.routes');
const settingsRoutes = require('./settings.routes');

// Phase 2: Procurement
const materialRequisitionRoutes = require('./materialRequisition.routes');
const purchaseOrderRoutes = require('./purchaseOrder.routes');
const grnRoutes = require('./grn.routes');

// Phase 3: Issue
// (Job Work Challans moved to the manufacturing module)
const materialIssueRoutes = require('./materialIssue.routes');

// Phase 4: Audit & Adjustments
const stockAdjustmentRoutes = require('./stockAdjustment.routes');
const stockTransferRoutes = require('./stockTransfer.routes');
const supplierTermsRoutes = require('./supplierTerms.routes');
const gateEntryRoutes = require('./gateEntry.routes');
const inventoryAuditRoutes = require('./inventoryAudit.routes');
const vendorRFQRoutes = require('./vendorRFQ.routes');

// Phase 5: Reports & Dashboard
const reportsRoutes = require('./reports.routes');
const dashboardRoutes = require('./dashboard.routes');
const inventoryTransactionRoutes = require('./inventoryTransaction.routes');

// Phase 6: Purchase Return & Debit Note
const purchaseReturnRoutes = require('./purchaseReturn.routes');
const debitNoteRoutes = require('./debitNote.routes');

// Mount all sub-routes
// Phase 1
router.use('/locations', locationRoutes);
router.use('/stock', stockRoutes);
router.use('/settings', settingsRoutes);

// Phase 2
router.use('/material-requisition', materialRequisitionRoutes);
router.use('/purchase-order', purchaseOrderRoutes);
router.use('/grn', grnRoutes);

// Phase 3
router.use('/material-issue', materialIssueRoutes);

// Phase 4
router.use('/adjustments', stockAdjustmentRoutes);
router.use('/stock-transfers', stockTransferRoutes);
router.use('/supplier-terms', supplierTermsRoutes);
router.use('/gate-entries', gateEntryRoutes);
router.use('/audits', inventoryAuditRoutes);
router.use('/rfq', vendorRFQRoutes);
// Quotation Review (comparative statement, CS): the reviewer selects the supplier of an RFQ and sends it for PO
router.use('/quotation-review', require('./quotationReview.routes'));

// Phase 5
router.use('/reports', reportsRoutes);
router.use('/dashboard', dashboardRoutes);
router.use('/transaction', inventoryTransactionRoutes);
// Reorder levels and Low stock (projected stock per item; one draft MR for the low items)
router.use('/reorder', require('./reorder.routes'));

// Phase 6
router.use('/purchase-return', purchaseReturnRoutes);
router.use('/debit-note', debitNoteRoutes);

// Activity timeline (MR, RFQ)
router.use('/activity', require('./activity.routes'));
// Files attached to an MR / RFQ / PO (Cloudinary on the live system)
router.use('/attachments', require('./attachments.routes'));
// WhatsApp set-up (status, test message, templates)
router.use('/whatsapp', require('./whatsapp.routes'));

module.exports = router;
