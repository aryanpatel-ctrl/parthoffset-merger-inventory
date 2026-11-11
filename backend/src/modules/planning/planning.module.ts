import { Module } from '@nestjs/common';
import { MastersModule } from '../masters/masters.module';
import { StockModule } from '../stock/stock.module';
import { PlanningService } from './planning.service';

/** MRP: what to replenish, over stock and purchasing. It recommends; a requisition asks; a PO commits */
@Module({ imports: [MastersModule, StockModule], providers: [PlanningService], exports: [PlanningService] })
export class PlanningModule {}
