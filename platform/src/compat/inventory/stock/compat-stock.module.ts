import { Module } from '@nestjs/common';
import { CompatInventoryDashboardController } from './compat-dashboard.controller';
import { InventoryModule } from '../../../modules/inventory/inventory.module';
import { MastersModule } from '../../../modules/masters/masters.module';
import { StockReportsService } from '../../../modules/reports/stock-reports.service';
import { CompatAdjustmentsController, CompatCancelledAdjustmentsController, CompatStockActivityController } from './compat-adjustments.controller';
import { CompatInventoryReportsController, CompatInventorySettingsController } from './compat-inventory-settings.controller';
import { CompatMaterialIssueController, CompatStockTransfersController } from './compat-not-on-platform.controller';
import { CompatReorderController } from './compat-reorder.controller';
import { CompatLocationsController, CompatStockController } from './compat-stock.controller';
import { StockViewService } from './stock-view.service';

/**
 * Phase S2, stock: the current screens' inventory paths (see ../compat-inventory.module.ts) for stock, the ledger
 * check, quarantine, storage locations, low stock / reorder levels, stock adjustments, the inventory settings the
 * forms read and the stock reports; stock transfers and material issue documents answer that they are not on the
 * platform. StockReportsService (the reports module's, stateless, not exported there) is provided here too.
 */
@Module({
  imports: [InventoryModule, MastersModule],
  controllers: [
    CompatStockController, CompatLocationsController, CompatReorderController, CompatAdjustmentsController, CompatCancelledAdjustmentsController,
    CompatStockActivityController, CompatStockTransfersController, CompatMaterialIssueController, CompatInventorySettingsController, CompatInventoryReportsController,
    CompatInventoryDashboardController,
  ],
  providers: [StockViewService, StockReportsService],
})
export class CompatStockModule {}
