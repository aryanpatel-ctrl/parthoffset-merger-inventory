import { Module, OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { SettingsService } from '../../core/settings/settings.service';
import { DUE_SOON_DAYS, DUE_SOON_SETTING } from './domain/dashboard-rules';
import { StockModule } from '../stock/stock.module';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';

/** The dashboard: read models over every module's documents (it writes nothing, and owns no table) */
@Module({
  imports: [StockModule],
  controllers: [DashboardController],
  providers: [DashboardService],
  // The compatibility layer's dashboard routes (src/compat/admin) call it too
  exports: [DashboardService],
})
export class DashboardModule implements OnModuleInit {
  constructor(private readonly settings: SettingsService) {}

  onModuleInit(): void {
    this.settings.define({ key: DUE_SOON_SETTING, label: 'Home page: an order due within this many days counts as due soon', schema: z.number().int().min(1).max(90), default: DUE_SOON_DAYS, scopes: ['tenant'] });
  }
}
