import { Module } from '@nestjs/common';
import { MastersModule } from '../../../modules/masters/masters.module';
import { InventoryModule } from '../../../modules/inventory/inventory.module';
import { ProductionModule } from '../../../modules/production/production.module';
import { CompatMrActivityController, CompatMrController } from './compat-mr.controller';
import { CompatOrderIncreaseController } from './compat-order-increase.controller';

/**
 * Phase S2, mr: material requisitions and Inventory › Review (/inventory/material-requisition), and the MR's activity
 * timeline (/inventory/activity/mr/:docId), on the platform's MR, list, stock and Job Card services (see
 * ../compat-inventory.module.ts)
 */
@Module({
  imports: [InventoryModule, MastersModule, ProductionModule],
  controllers: [CompatMrController, CompatMrActivityController, CompatOrderIncreaseController],
  providers: [],
})
export class CompatMrModule {}
