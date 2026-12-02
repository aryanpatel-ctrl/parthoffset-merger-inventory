import { Module, OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { SettingsService } from '../../core/settings/settings.service';
import { MastersModule } from '../masters/masters.module';
import { StockModule } from '../stock/stock.module';
import { MR_CONSIDER_MOQ, MR_CONSIDER_PROJECTED_QTY, MR_INCLUDE_SAFETY_STOCK, MR_REQUIRED_BY, MaterialPlanService } from './material-plan.service';
import { NIGHTLY_MRP, PlanningService } from './planning.service';

/**
 * MRP: what to replenish, over stock and purchasing. It recommends; a requisition asks; a PO commits. Also the job's material
 * plan (raw-material figures, the Production Planning Report: BUILD-PLAN Phase 4, 2026-12-01)
 */
@Module({ imports: [MastersModule, StockModule], providers: [PlanningService, MaterialPlanService], exports: [PlanningService, MaterialPlanService] })
export class PlanningModule implements OnModuleInit {
  constructor(private readonly settings: SettingsService) {}

  onModuleInit(): void {
    const scopes: ('tenant' | 'company' | 'plant')[] = ['tenant', 'company'];
    this.settings.define({ key: NIGHTLY_MRP, label: 'Run MRP every night: it only proposes (no requisition, RFQ or PO is made); a planner makes the Purchase Requisition', schema: z.boolean(), default: true, scopes });
    // ERPNext's Production Plan options for raw materials, with its defaults (A-production-plan 6.6.4)
    this.settings.define({ key: MR_CONSIDER_PROJECTED_QTY, label: 'Consider Projected Qty in Calculation (RM): a job\'s Required Qty = Reqd Qty − the projected qty of the rest of the company', schema: z.boolean(), default: true, scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: MR_INCLUDE_SAFETY_STOCK, label: 'Include Safety Stock in Required Qty Calculation', schema: z.boolean(), default: false, scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: MR_CONSIDER_MOQ, label: 'Consider Minimum Order Qty: a Required Qty below the MOQ is raised to it', schema: z.boolean(), default: false, scopes: ['tenant', 'company', 'plant'] });
    this.settings.define({ key: MR_REQUIRED_BY, label: 'Required By of a job\'s materials: the job\'s delivery date (delivery_date), or today + the material\'s lead time (lead_time)', schema: z.enum(['delivery_date', 'lead_time']), default: 'delivery_date', scopes: ['tenant', 'company', 'plant'] });
  }
}
