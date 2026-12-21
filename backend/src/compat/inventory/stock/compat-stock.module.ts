import { CompatNumberSeriesController } from './compat-number-series.controller';
import { CompatFloorPeopleController, CompatOperationStandardsController, CompatProcessTypesController, CompatReasonsController } from './compat-floor-masters.controller';
import { CompatApprovalRulesController, CompatRoutingsController } from './compat-rules-routings.controller';
import { CompatOrganisationController, CompatShiftsController } from './compat-organisation.controller';
import { CompatPlanningPoliciesController } from './compat-planning-policies.controller';
import { CompatPlanningController } from './compat-planning.controller';
import { PlanningModule } from '../../../modules/planning/planning.module';
import { CompatStoragePoliciesController } from './compat-storage-policies.controller';
import { CompatSystemSettingsController } from './compat-system-settings.controller';
import { Module } from '@nestjs/common';
import { CompatInventoryDashboardController } from './compat-dashboard.controller';
import { StockModule } from '../../../modules/stock/stock.module';
import { PurchasingModule } from '../../../modules/purchasing/purchasing.module';
import { ReceivingModule } from '../../../modules/receiving/receiving.module';
import { MastersModule } from '../../../modules/masters/masters.module';
import { StockReportsService } from '../../../modules/reports/stock-reports.service';
import { BatchTraceService } from '../../../modules/reports/batch-trace.service';
import { CompatAdjustmentsController, CompatCancelledAdjustmentsController, CompatStockActivityController } from './compat-adjustments.controller';
import { CompatInventoryReportsController, CompatInventorySettingsController } from './compat-inventory-settings.controller';
import { CompatMaterialIssueController, CompatStockTransfersController } from './compat-stock-documents.controller';
import { CompatReorderController } from './compat-reorder.controller';
import { CompatToolsController } from './compat-tools.controller';
import { CompatLineStockController } from './compat-line-stock.controller';
import { CompatStockEntriesController, CompatStockEntryTypesController } from './compat-stock-entries.controller';
import { LineStockService } from './line-stock.service';
import { CompatLocationsController, CompatStockController } from './compat-stock.controller';
import { StockViewService } from './stock-view.service';
import { CompatQualityHoldsController } from './compat-quality-holds.controller';

/**
 * Phase S2, stock: the current screens' inventory paths (see ../compat-inventory.module.ts) for stock, the ledger
 * check, quarantine, storage locations, low stock / reorder levels, stock adjustments, the inventory settings the
 * forms read and the stock reports; stock transfers and material issue slips (S5b) on the platform's own documents. StockReportsService and BatchTraceService (the reports module's, stateless) are provided here too.
 */
@Module({
  imports: [PlanningModule, StockModule, PurchasingModule, ReceivingModule, MastersModule],
  controllers: [
    CompatStockController, CompatLocationsController, CompatOrganisationController, CompatShiftsController, CompatReasonsController, CompatProcessTypesController, CompatNumberSeriesController, CompatFloorPeopleController, CompatOperationStandardsController, CompatApprovalRulesController, CompatRoutingsController, CompatReorderController, CompatPlanningPoliciesController, CompatPlanningController, CompatStoragePoliciesController, CompatAdjustmentsController, CompatCancelledAdjustmentsController,
    CompatStockActivityController, CompatStockTransfersController, CompatMaterialIssueController, CompatInventorySettingsController, CompatInventoryReportsController,
    CompatInventoryDashboardController,
    CompatSystemSettingsController,
    CompatToolsController,
    CompatLineStockController,
    // ERPNext's Stock Entry and Stock Entry Type (package P4)
    CompatStockEntryTypesController, CompatStockEntriesController,
    // Quality Holds of a material lot (owner 2026-12-21, plan.txt step 25)
    CompatQualityHoldsController,
  ],
  providers: [StockViewService, StockReportsService, BatchTraceService, LineStockService],
})
export class CompatStockModule {}
