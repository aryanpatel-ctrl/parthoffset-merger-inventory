import { Module, OnModuleInit } from '@nestjs/common';
import { MastersModule } from '../masters/masters.module';
import { ProcessStepsModule } from '../process-steps/process-steps.module';
import { JobCardHooks } from '../production/job-card-hooks';
import { ProductionModule } from '../production/production.module';
import { StockModule } from '../stock/stock.module';
import { JobFloorService } from './job-floor.service';
import { JobReleaseService } from './job-release.service';
import { JobScheduleService } from './job-schedule.service';
import { JobFloorController, JobReleaseController, JobScheduleController } from './manufacturing.controller';

/**
 * Manufacturing (SAP PP shop floor control): what happens to a Job Card once it goes to the floor. Above production and
 * process steps: a release asks both, and neither knows of it
 */
@Module({
  imports: [MastersModule, ProductionModule, ProcessStepsModule, StockModule],
  controllers: [JobReleaseController, JobScheduleController, JobFloorController],
  providers: [JobReleaseService, JobScheduleService, JobFloorService],
  exports: [JobReleaseService, JobScheduleService, JobFloorService],
})
export class ManufacturingModule implements OnModuleInit {
  constructor(private readonly hooks: JobCardHooks, private readonly release: JobReleaseService) {}

  onModuleInit(): void {
    this.hooks.onCancelled((ctx, e) => this.release.cardCancelled(ctx, e.cardId, e.reason));
    this.hooks.onResized((ctx, e) => this.release.cardResized(ctx, e.cardId, e.extraSheets, e.extraPaper));
    this.hooks.onIssuing((ctx, e) => this.release.refuseIfHeld(ctx, e));
  }
}
