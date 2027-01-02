import { Injectable } from '@nestjs/common';
import type { Ctx } from '../../db/db.service';
import { JobWorkService } from './job-work.service';
import { ShopFloorService } from './shop-floor.service';

/** Where a quantity of work in process stands */
export const WIP_STATES = ['passed', 'withQc', 'rework', 'rejected', 'outside'] as const;
export type WipState = (typeof WIP_STATES)[number];
export const WIP_WORDS: Record<WipState, string> = { passed: 'Waiting for the next step', withQc: 'With QC', rework: 'In rework', rejected: 'Rejected, to decide', outside: 'At a job worker' };

/**
 * Work in process between the steps (the architecture flow: the process-wise WIP ledger and the vendor WIP ledger).
 * Nothing is stored for it: it is read from what the floor recorded (each operation's count, QC's results, what the
 * next operation took in, the job work challans and their receipts), so it can never disagree with the Shop Floor.
 * One row an operation of an open work order with what lies after it now and where; what a job worker holds is its own
 * row. With them the totals by the process the work waits for, and by job worker
 */
@Injectable()
export class WipService {
  constructor(private readonly floor: ShopFloorService, private readonly jobWork: JobWorkService) {}

  private async rows(ctx: Ctx) {
    const orders = await this.floor.openOrders(ctx);
    const out: {
      id: string; woId: string; woNumber: string; productName: string | null; dueDate: string | null; seq: number; after: string; process: string; waitsFor: string; state: WipState; stateWord: string;
      quantity: number; unit: string; jobWorker: string | null; jobWorkId: string | null; jobWorkNumber: string | null; expectedReturn: string | null; overdue: boolean;
    }[] = [];
    // What the job workers hold now: sent on a challan, not yet received back
    const sent = (await this.jobWork.list(ctx, { tab: 'sent', limit: 100 })).data.filter((j) => j.outside > 0);
    for (const o of orders) {
      const wip = await this.floor.wipBetween(ctx, o.woId);
      const base = { woId: o.woId, woNumber: wip.woNumber, productName: o.productName, dueDate: o.dueDate ? String(o.dueDate).slice(0, 10) : null, jobWorker: null, jobWorkId: null, jobWorkNumber: null, expectedReturn: null, overdue: false };
      for (const l of wip.lines) {
        const waitsFor = [...new Set(l.next.map((n) => n.process))].join(', ') || 'Finished goods receipt';
        // Of what passed, the part the next operation's job worker holds is his row, not the floor's
        const away = sent.filter((j) => j.woId === o.woId && l.next.some((n) => n.seq === j.seq)).reduce((t, j) => t + j.outside, 0);
        const parts: [WipState, number][] = [['passed', Math.max(0, l.passed - away)], ['withQc', l.withQc], ['rework', l.rework], ['rejected', l.rejected]];
        for (const [state, quantity] of parts) {
          if (quantity > 0) out.push({ ...base, id: `${o.woId}:${l.seq}:${state}`, seq: l.seq, after: `${l.seq} ${l.label}`, process: l.process, waitsFor: state === 'passed' ? waitsFor : l.process, state, stateWord: WIP_WORDS[state], quantity, unit: l.unit });
        }
      }
    }
    for (const j of sent) {
      out.push({
        id: `jwo:${j.id}`, woId: j.woId, woNumber: j.woNumber, productName: j.productName, dueDate: null, seq: j.seq, after: `${j.seq} ${j.operation}`, process: j.operation, waitsFor: j.operation, state: 'outside', stateWord: WIP_WORDS.outside,
        quantity: j.outside, unit: j.inUnit, jobWorker: j.jobWorker ?? j.supplierName ?? null, jobWorkId: j.id, jobWorkNumber: j.number, expectedReturn: j.expectedReturn ? String(j.expectedReturn).slice(0, 10) : null, overdue: j.overdue,
      });
    }
    return out;
  }

  /**
   * The WIP view: ?tab= passed / withQc / rework / rejected / outside, a word of the work order, product, process or job
   * worker. With each tab's count, the totals by the process the work waits for (a unit each) and by job worker
   */
  async list(ctx: Ctx, query: { tab?: string | null; q?: string | null; page?: number; limit?: number }) {
    const all = await this.rows(ctx);
    const tab = WIP_STATES.find((t) => t === query.tab);
    const word = query.q?.trim().toLowerCase();
    const filtered = all.filter((r) => (!tab || r.state === tab) && (!word || [r.woNumber, r.productName, r.after, r.waitsFor, r.jobWorker, r.jobWorkNumber].some((x) => String(x ?? '').toLowerCase().includes(word))));
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 25));
    const counts: Record<string, number> = { all: all.length };
    for (const t of WIP_STATES) counts[t] = all.filter((r) => r.state === t).length;
    const sum = (rows: typeof all, key: (r: (typeof all)[number]) => string) => {
      const m = new Map<string, { name: string; unit: string; quantity: number; jobs: Set<string> }>();
      for (const r of rows) {
        const k = `${key(r)}|${r.unit}`;
        const at = m.get(k) ?? { name: key(r), unit: r.unit, quantity: 0, jobs: new Set<string>() };
        at.quantity += r.quantity; at.jobs.add(r.woId); m.set(k, at);
      }
      return [...m.values()].map((x) => ({ name: x.name, unit: x.unit, quantity: x.quantity, jobs: x.jobs.size })).sort((a, b) => b.quantity - a.quantity);
    };
    return {
      data: filtered.slice((page - 1) * limit, page * limit),
      pagination: { total: filtered.length, page, limit, totalPages: Math.ceil(filtered.length / limit), hasNextPage: page * limit < filtered.length, hasPrevPage: page > 1 },
      counts,
      byProcess: sum(all.filter((r) => r.state === 'passed'), (r) => r.waitsFor),
      withQc: sum(all.filter((r) => r.state === 'withQc' || r.state === 'rework' || r.state === 'rejected'), (r) => r.process),
      byJobWorker: sum(all.filter((r) => r.state === 'outside'), (r) => r.jobWorker ?? 'Job worker'),
    };
  }
}
