import { Injectable } from '@nestjs/common';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import { DomainError } from '../../core/domain-error';
import { AuditService } from '../../core/audit/audit.service';
import { SettingsService } from '../../core/settings/settings.service';
import type { Ctx } from '../../db/db.service';
import { qcInstruments } from '../../db/schema';

/** QC's instruments past their calibration date read nothing (stop), or are only shown so (allow) */
export const INSTRUMENT_OVERDUE = 'manufacturing.qc.instrument_overdue';
const TYPE = 'qc_instrument';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export interface InstrumentInput { code?: unknown; name?: unknown; calibratedOn?: unknown; dueOn?: unknown; certificateNo?: unknown; reason?: unknown }

const textOf = (v: unknown, what: string, min: number, max: number): string | null => {
  const t = typeof v === 'string' ? v.trim() : '';
  if (!t && min === 0) return null;
  if (t.length < min || t.length > max) throw new DomainError(`${what} is ${min || 1} to ${max} characters`, 422);
  return t;
};
const dayOf = (v: unknown, what: string): string | null => {
  const t = typeof v === 'string' ? v.trim().slice(0, 10) : '';
  if (!t) return null;
  if (!DAY.test(t) || Number.isNaN(Date.parse(t))) throw new DomainError(`${what} is not a date`, 422);
  return t;
};

/**
 * The instruments QC reads with (owner 2027-01-01): a spectrophotometer, a GSM cutter, a caliper …, each with the day it
 * was calibrated and the day it is due again. A check point of a QC template names one; past its due day it reads
 * nothing until it is calibrated (a setting: stop or allow)
 */
@Injectable()
export class QcInstrumentsService {
  constructor(private readonly audit: AuditService, private readonly settings: SettingsService) {}

  /** All of them by name, each active or not, and whether its calibration is over */
  async list(ctx: Ctx, today: string) {
    const rows = await ctx.tx.select().from(qcInstruments).orderBy(asc(qcInstruments.name), asc(qcInstruments.code));
    return rows.map(({ tenantId: _t, createdBy: _c, ...r }) => ({ ...r, overdue: !!r.dueOn && r.dueOn < today, state: r.status !== 1 ? 'inactive' : r.dueOn && r.dueOn < today ? 'due' : 'active' }));
  }

  private valid(input: InstrumentInput) {
    const calibratedOn = dayOf(input.calibratedOn, 'The day it was calibrated');
    const dueOn = dayOf(input.dueOn, 'The day it is due again');
    if (calibratedOn && dueOn && dueOn < calibratedOn) throw new DomainError('The next calibration can\'t be before the last one', 422);
    return { code: textOf(input.code, 'The code', 1, 40) as string, name: textOf(input.name, 'The name', 2, 80) as string, calibratedOn, dueOn, certificateNo: textOf(input.certificateNo, 'The certificate number', 0, 80) };
  }

  private async free(ctx: Ctx, code: string, id: string | null) {
    const [x] = await ctx.tx.select({ id: qcInstruments.id, name: qcInstruments.name }).from(qcInstruments).where(sql`lower(${qcInstruments.code}) = lower(${code})`).limit(1);
    if (x && x.id !== id) throw new DomainError(`Code ${code} is ${x.name}'s already`, 409);
  }

  async create(ctx: Ctx, input: InstrumentInput) {
    const v = this.valid(input);
    await this.free(ctx, v.code, null);
    const [r] = await ctx.tx.insert(qcInstruments).values({ tenantId: ctx.tenantId, ...v, createdBy: ctx.userId }).returning({ id: qcInstruments.id });
    await this.audit.record(ctx, { docType: TYPE, docId: r.id, action: 'create', changes: [{ field: 'name', from: null, to: v.name }] });
    return { id: r.id, ...v };
  }

  private async row(ctx: Ctx, id: string) {
    const [r] = await ctx.tx.select().from(qcInstruments).where(eq(qcInstruments.id, id)).for('update').limit(1);
    if (!r) throw new DomainError('Instrument not found', 404);
    return r;
  }

  async update(ctx: Ctx, id: string, input: InstrumentInput) {
    const before = await this.row(ctx, id);
    const v = this.valid(input);
    await this.free(ctx, v.code, id);
    const changes = (Object.keys(v) as (keyof typeof v)[]).filter((k) => before[k] !== v[k]).map((k) => ({ field: k, from: before[k], to: v[k] }));
    if (!changes.length) return { id, ...v };
    await ctx.tx.update(qcInstruments).set({ ...v, updatedAt: new Date() }).where(eq(qcInstruments.id, id));
    await this.audit.record(ctx, { docType: TYPE, docId: id, action: 'update', changes });
    return { id, ...v };
  }

  async setStatus(ctx: Ctx, id: string, active: boolean, reason?: string) {
    const before = await this.row(ctx, id);
    const status = active ? 1 : 0;
    if (before.status === status) return { id, name: before.name };
    await ctx.tx.update(qcInstruments).set({ status, updatedAt: new Date() }).where(eq(qcInstruments.id, id));
    await this.audit.record(ctx, { docType: TYPE, docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to: status }], reason });
    return { id, name: before.name };
  }

  /** Why a check can't be made with the instruments its points name: one is past its calibration date; null: it may */
  async overdueWhy(ctx: Ctx, points: { parameter: string; instrumentId?: string | null }[], today: string, scope: { plantId?: string }): Promise<string | null> {
    const ids = [...new Set(points.map((p) => p.instrumentId).filter((x): x is string => !!x))];
    if (!ids.length || (await this.settings.get<string>(ctx, INSTRUMENT_OVERDUE, scope)).value === 'allow') return null;
    const late = (await ctx.tx.select().from(qcInstruments).where(inArray(qcInstruments.id, ids))).filter((r) => r.dueOn && r.dueOn < today);
    return late.length ? late.map((r) => `${r.name} (${r.code}) was due for calibration on ${r.dueOn}: calibrate it and give the new date (Master › QC Instruments) before it is read`).join('; ') : null;
  }
}
