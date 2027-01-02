import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { printingSheetOf, SheetSize } from '../production/domain/sheet-checks';
import type { JobAsk } from './domain/schedule-rules';
import type { JobDetailsService } from './job-details.service';

/** A sheet size as it is written (20 x 30, 20x30, 20 × 30), in inches */
const sizeOf = (v: string | null | undefined): SheetSize | null => {
  const m = /(\d+(?:\.\d+)?)\s*[x×X*]\s*(\d+(?:\.\d+)?)/.exec(String(v ?? ''));
  return m && Number(m[1]) > 0 && Number(m[2]) > 0 ? { widthIn: Number(m[1]), lengthIn: Number(m[2]) } : null;
};

/**
 * What the job asks of a machine (the architecture flow, APS: machine capability): the sheet it runs (the Job Sheet's
 * job size; else the paper, or its share at a cut), its paper's weight and the most colours on one side. Null when its
 * Job Sheet can't be read: nothing known checks nothing. Asked when a card is placed, and again when it is started on
 * a machine other than the planned one
 */
export const jobAskOf = async (details: JobDetailsService, ctx: Ctx, wo: { jobSheetId: string; jobPlanId: string }): Promise<JobAsk | null> => {
  try {
    const d = await details.of(ctx, wo.jobSheetId);
    const plan = await details.sheetPlan(ctx, wo.jobPlanId);
    const paper = sizeOf(d.paper.sizeIn);
    const page = sizeOf(d.sheetSizeIn);
    const sheet = printingSheetOf(paper, Number(plan.paperCut) || 1, page)
      ?? (page ? { size: page, area: page.widthIn * page.lengthIn, words: `the ${page.widthIn} × ${page.lengthIn} sheet` } : null);
    const gsm = [d.paper.gsm, ...d.products.map((p) => p.gsm)].map((g) => Number(g)).find((g) => g > 0) ?? null;
    return { paperSheet: printingSheetOf(paper, 1, null) ?? sheet, sheet, gsm, colours: Math.max(d.front.colourCount, d.back.colourCount) };
  } catch (e) {
    if (e instanceof DomainError) return null;
    throw e;
  }
};
