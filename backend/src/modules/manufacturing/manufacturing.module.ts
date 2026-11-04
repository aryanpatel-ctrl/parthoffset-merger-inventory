import { Module } from '@nestjs/common';
import { MastersModule } from '../masters/masters.module';
import { ProcessStepsModule } from '../process-steps/process-steps.module';
import { ProductionModule } from '../production/production.module';
import { StockModule } from '../stock/stock.module';
import { JobReleaseService } from './job-release.service';
import { JobReleaseController } from './manufacturing.controller';

/**
 * Manufacturing (SAP PP shop floor control): what happens to a Job Card once it goes to the floor. Above production and
 * process steps: a release asks both, and neither knows of it
 */
@Module({
  imports: [MastersModule, ProductionModule, ProcessStepsModule, StockModule],
  controllers: [JobReleaseController],
  providers: [JobReleaseService],
  exports: [JobReleaseService],
})
export class ManufacturingModule {}
