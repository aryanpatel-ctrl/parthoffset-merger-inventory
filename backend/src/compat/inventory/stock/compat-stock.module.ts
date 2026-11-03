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
import { CompatLocationsController, CompatStockController } from './compat-stock.controller';
import { StockViewService } from './stock-view.service';

/**
 * Phase S2, stock: the current screens' inventory paths (see ../compat-inventory.module.ts) for stock, the ledger
 * check, quarantine, storage locations, low stock / reorder levels, stock adjustments, the inventory settings the
 * forms read and the stock reports; stock transfers and material issue slips (S5b) on the platform's own documents. StockReportsService and BatchTraceService (the reports module's, stateless) are provided here too.
 */
@Module({
  imports: [StockModule, PurchasingModule, ReceivingModule, MastersModule],
  controllers: [
    CompatStockController, CompatLocationsController, CompatReorderController, CompatAdjustmentsController, CompatCancelledAdjustmentsController,
    CompatStockActivityController, CompatStockTransfersController, CompatMaterialIssueController, CompatInventorySettingsController, CompatInventoryReportsController,
    CompatInventoryDashboardController,
  ],
  providers: [StockViewService, StockReportsService, BatchTraceService],
})
export class CompatStockModule {}
