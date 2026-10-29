/**
 * Inventory Module
 * Contains all inventory-related pages, components, and services
 */

// Pages
export { default as MaterialRequisition } from './pages/MaterialRequisition';
export { default as MaterialRequisitionDoc } from './pages/MaterialRequisitionDoc';
export { default as MaterialReview } from './pages/MaterialReview';
export { default as MaterialReviewDetail } from './pages/MaterialReviewDetail';
export { default as StockItemPage } from './pages/StockItemPage';
export { default as StockLotRedirect } from './pages/StockLotRedirect';
export { default as QualityCheck } from './pages/QualityCheck';
export { default as QualityCheckDoc } from './pages/QualityCheckDoc';
export { default as VendorRFQPage } from './pages/VendorRFQPage';
export { default as VendorRFQForm } from './pages/VendorRFQForm';
export { default as PurchaseOrderPage } from './pages/PurchaseOrderPage';
export { default as PurchaseOrderForm } from './pages/PurchaseOrderForm';
export { default as GoodsReceiptNote } from './pages/GoodsReceiptNote';
export { default as GoodsReceiptNoteForm } from './pages/GoodsReceiptNoteForm';
export { default as MaterialIssue } from './pages/MaterialIssue';
export { default as MaterialIssueForm } from './pages/MaterialIssueForm';
export { default as StockAdjustment } from './pages/StockAdjustment';
export { default as StockAdjustmentForm } from './pages/StockAdjustmentForm';

// Services are centralized in /api/services/inventoryModule.service.js
// Import directly from there: import { ... } from '../../../api/services/inventoryModule.service';
