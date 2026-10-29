/**
 * Services barrel export
 * Consolidates 36 adapters into 9 organized services
 *
 * Usage:
 * import { authService, userService, masterService } from '../api/services';
 * // or
 * import { clientService, vendorService } from '../api/services';
 */

// Main service exports
export { default as authService } from './auth.service';
export { default as userService } from './user.service';
export { default as roleService } from './role.service';
export { default as masterService } from './master.service';
export { default as orderService } from './order.service';
export { default as productionService } from './production.service';
export { default as inventoryService } from './inventory.service';
export { default as processService } from './process.service';
export { default as reportsService } from './reports.service';
export { default as dispatchService } from './dispatch.service';

// Re-export individual services from master.service.js
export {
  clientService,
  vendorService,
  supplierService,
  productService,
  categoryService,
  departmentService,
  designationService,
  gstService,
  locationService,
} from './master.service';

// Re-export individual services from order.service.js
export {
  orderReceivedService,
  salesOrderBookingService,
  orderModeService,
} from './order.service';

// Re-export individual services from production.service.js
export {
  artWorkService,
  jobSheetService,
  jobCardService,
} from './production.service';

// Re-export individual services from inventory.service.js
export {
  paperService,
  paperTypeService,
  inkAndChemicalService,
  machineService,
  bindingService,
  coatingService,
  laminationService,
  pestingService,
} from './inventory.service';

// Re-export individual services from process.service.js
export {
  foilsService,
  embossService,
  dieDrawingService,
  printingPlateService,
  coatingPlateService,
  foilsBlockService,
  embossBlockService,
  offsetDieService,
} from './process.service';

// Re-export individual services from reports.service.js
export {
  orderReceivedReportService,
  salesOrderBookingReportService,
  artWorkReportService,
  jobSheetPreparationReportService,
  foilsReportService,
  embossReportService,
  dieDrawingReportService,
  printingPlateReportService,
  coatingPlateReportService,
  pendingQtyReportService,
  auditLogsService,
  dashboardService,
} from './reports.service';

// Re-export individual services from inventoryModule.service.js
export {
  materialRequisitionService,
  purchaseOrderService,
  vendorRFQService,
  grnService,
  materialIssueService,
  stockAdjustmentService,
  inventoryStockService,
  inventoryAuditService,
  inventorySettingsService,
} from './inventoryModule.service';

// Re-export individual services from manufacturingModule.service.js
export { jobWorkChallanService } from './manufacturingModule.service';
