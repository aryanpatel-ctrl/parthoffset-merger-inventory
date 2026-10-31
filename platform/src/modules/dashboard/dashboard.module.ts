import { Module } from '@nestjs/common';
import { InventoryModule } from '../inventory/inventory.module';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';

/** The dashboard: read models over every module's documents (it writes nothing, and owns no table) */
@Module({
  imports: [InventoryModule],
  controllers: [DashboardController],
  providers: [DashboardService],
  // The compatibility layer's dashboard routes (src/compat/admin) call it too
  exports: [DashboardService],
})
export class DashboardModule {}
