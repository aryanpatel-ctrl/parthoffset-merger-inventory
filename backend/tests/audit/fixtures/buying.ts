/**
 * Buying for the audit, through the application's own services and people: a Purchase Requisition for stock (Ravi makes
 * it, Meena approves it), a direct PO against its line, sent (Nita); a GRN made and sent to QC (Sunil); QC all accepted
 * (Qadir), which posts it.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { PlanningService } from '../../../src/modules/planning/planning.service';
import { DirectPoService } from '../../../src/modules/purchasing/direct-po.service';
import { PoService } from '../../../src/modules/purchasing/po.service';
import { GrnService } from '../../../src/modules/receiving/grn.service';
import { inDays, runner, World } from './world';

export const buying = (app: INestApplication, w: () => World) => {
  const { inT, who } = runner(app, w);
  const approvedPrq = async (itemId: string, quantity: number) => {
    const plan = app.get(PlanningService);
    const prq = await inT(async (ctx) => plan.stockRequisition(ctx, await who('ravi'), { plantId: w().ahd, reason: 'audit stock', lines: [{ itemId, quantity }] }), 'ravi');
    return inT(async (ctx) => plan.decide(ctx, await who('meena'), prq.id, 'approve'), 'meena');
  };
  const sentPo = async (itemId: string, quantity: number, uom?: string, poQuantity?: number) => {
    const approved = await approvedPrq(itemId, quantity);
    const po = await inT((ctx) => app.get(DirectPoService).create(ctx, undefined, { supplierId: w().local, mrId: approved.id, deliveryDate: inDays(7), paymentTerms: 'net_30', lines: [{ itemId, mrLineId: approved.lines[0].id, quantity: poQuantity ?? quantity, ...(uom ? { uom } : {}), rate: 10, gstPercent: 18 }] } as never));
    await inT((ctx) => app.get(PoService).update(ctx, po.id, { deliveryDate: inDays(7), modeOfTransport: 'road' }), 'nita');
    return inT(async (ctx) => app.get(PoService).send(ctx, po.id, 'manual', await who('nita')), 'nita');
  };
  const grnInQc = async (po: { id: string; lines: { id: string; quantity: number }[] }, quantity?: number) => {
    const grns = app.get(GrnService);
    const grn = await inT(async (ctx) => grns.create(ctx, { poId: po.id, storageLocationId: w().store, challanNo: `DC-${randomUUID().slice(0, 6)}`, lines: [{ poLineId: po.lines[0].id, quantity: quantity ?? po.lines[0].quantity }] }, await who('sunil')), 'sunil');
    await inT(async (ctx) => grns.sendToQc(ctx, grn.id, await who('sunil')), 'sunil');
    return inT((ctx) => grns.get(ctx, grn.id), 'sunil');
  };
  const qcAll = async (grn: { id: string; lines: { id: string; receivedStock: number }[] }) => {
    const done = await inT(async (ctx) => app.get(GrnService).recordQc(ctx, await who('qadir'), grn.id, { lines: grn.lines.map((l) => ({ lineId: l.id, accepted: l.receivedStock })) }), 'qadir');
    if (!done.posted) throw new Error(`QC of ${done.grn.number} not posted: ${done.postError}`);
    return done.grn;
  };
  return { approvedPrq, sentPo, grnInQc, qcAll };
};
