/**
 * Manufacturing Module
 * Contains shop-floor pages: Job Work Outward / Inward and Inventory Tracking
 */

// Pages
export { default as JobWorkOutward } from './pages/JobWorkOutward';
export { default as JobWorkInward } from './pages/JobWorkInward';
export { default as JobWorkChallanForm } from './pages/JobWorkChallanForm';
export { default as InventoryTracking } from './pages/InventoryTracking';

// Services are centralized in /api/services/manufacturingModule.service.js
// Import directly from there: import { ... } from '../../../api/services/manufacturingModule.service';
