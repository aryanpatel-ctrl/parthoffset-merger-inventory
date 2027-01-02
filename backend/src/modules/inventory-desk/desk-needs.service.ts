import { Injectable } from '@nestjs/common';
import { Principal, assertCan } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { MrService } from '../stock/mr.service';
import { itemFacts, q3 } from './item-views';

type ReviewDecision = Parameters<MrService['review']>[3][number];

/** Review in one click (owner 2027-01-01): every line still open approved as asked, from stock first, the rest to buy */
@Injectable()
export class DeskNeedsService {
  constructor(private readonly mrs: MrService) {}

  async approve(ctx: Ctx, actor: Principal, mrId: string) {
    await this.mrs.lock(ctx, mrId);
    const mr = await this.mrs.get(ctx, mrId);
    assertCan(actor, 'materialRequisition_approve', { companyId: mr.companyId, plantId: mr.plantId }, `approve ${mr.number}`);
    const open = mr.lines.filter((l) => !l.alternativeOf && l.decision === 'pending');
    if (!open.length) throw new DomainError(`${mr.number} has nothing waiting for approval`, 409);
    const facts = await itemFacts(ctx, open.map((l) => l.itemId));
    const forJob = ['job', 'supplementary'].includes(mr.mrType);
    const figures = new Map((await this.mrs.figures(ctx, mrId)).map((f) => [f.lineId, f.figures]));
    const decisions: ReviewDecision[] = [];
    let short = 0;
    for (const l of open) {
      if (!forJob) short += 1; // asked for stock: all of it is bought
      // Its stock was chosen by the reviewer already (Stock ▸: another paper, less approved, a part bought): kept as chosen
      else if (l.buyQty !== null || l.reviewQty !== null || mr.lines.some((x) => x.alternativeOf === l.id)) short += (l.buyQty ?? 0) > 0 ? 1 : 0;
      else if (!facts.get(l.itemId)!.floor) {
        const take = Math.min(figures.get(l.id)?.free ?? 0, l.quantity);
        if (take < l.quantity) short += 1;
        await this.mrs.setStockChoice(ctx, actor, mrId, l.id, { approvedQty: l.quantity, fromStock: take, buy: q3(l.quantity - take), alternatives: [] });
      }
      decisions.push({ lineId: l.id, decision: 'approve', ...(l.reviewQty === null ? {} : { quantity: l.reviewQty, reason: mr.lines.some((x) => x.alternativeOf === l.id) ? 'Other paper used instead' : 'As chosen in Stock' }) });
    }
    return { mr: await this.mrs.review(ctx, actor, mrId, decisions), lines: open.length, short };
  }
}
