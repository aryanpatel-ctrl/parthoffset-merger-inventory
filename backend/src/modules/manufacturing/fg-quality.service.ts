import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { OrgService } from '../../core/org/org.service';
import { localToday } from '../../common/local-dates';
import { SettingsService } from '../../core/settings/settings.service';
import { sortOf } from '../../common/list-sort';
import type { Ctx } from '../../db/db.service';
import {
  companies, documents, fgQualityCheckLines, fgQualityChecks, items, ordersReceived, productionReceiptLines, productionReceipts, reasons, users,
} from '../../db/schema';
import { StockLedgerService } from '../stock/stock-ledger.service';
import { QcParameter, QcReading, QC_COUNTS_ONLY, failedOf, judgeAll, specOf } from './domain/qc-readings';
import { QcCheckListService } from './qc-check-list.service';

/** The FG Quality Check's document type (ERPNext: Quality Inspection) */
export const FQC = 'FQC';

/**
 * The checks a carton's final inspection asks when no check list covers its category (research_notes/…/
 * carton_qc_and_floor_ui.md: packing and final inspection), each judged by hand: pass, fail or not applicable. Owner
 * 2026-11-22: kept as Masters › QC Check Lists › "Standard final checks" (migration 0173, a list for every category);
 * this list is only what a business with no final check list in use at all is asked (once there are lists, a product
 * none covers waits for its list: form's hint)
 */
export const FG_CHECKS = [
  'Print and colour against the OK sheet',
  'Text, barcode and Pharmacode against the approved artwork',
  'Size and creasing against the die drawing',
  'Coating, lamination and foil',
  'Gluing: glue line, bond, squareness',
  'Count per shipper and labels',
  'No mixed versions, no damage',
];

const q3 = (n: number) => Math.round(n * 1000) / 1000;

type GivenReading = Partial<QcReading>;
export interface FgCheckInput {
  inspectionDate?: string | null;
  sampleSize?: number | null;
  /** The same readings for every product (a receipt of one product, or as before check lists) */
  checks?: GivenReading[];
  /** Four buckets (owner 2026-12-20): rework (blocked, Start rework) and on hold (quality stock, with why) besides accepted and rejected */
  lines?: { lineNo?: number; accepted?: number; rejected?: number; rework?: number; onHold?: number; holdReason?: string | null; rejectReasonId?: string | null; checks?: GivenReading[] }[];
  note?: string | null;
}
/** The default checks as parameters judged by hand */
const DEFAULT_PARAMS: QcParameter[] = FG_CHECKS.map((parameter) => ({ parameter, numeric: false }));

/**
 * FG Quality Checks (manufacturing F6; ERPNext: Quality Inspection of the finished goods; SAP QM: the inspection lot and
 * its usage decision): a Production Receipt's pieces wait in the finished goods store as quality stock; the inspection
 * records its checks and splits each product's lot: accepted to usable stock (dispatch takes it, F7), rejected to the
 * plant's quarantine as blocked stock, still its order's, with a reason. One per receipt. Cancelled with a reason while
 * that stock is untouched: the pieces wait for their QC again
 */
/** A setting (owner 2026-11-22): the one who made a Production Receipt may not decide its QC (off unless said) */
export const FG_QC_NOT_BY_RECEIVER = 'manufacturing.fg_qc_not_by_receiver';

@Injectable()
export class FgQualityService {
  constructor(private readonly docs: DocumentService, private readonly org: OrgService, private readonly ledger: StockLedgerService, private readonly lists: QcCheckListService, private readonly settings: SettingsService) {}

  /** The live check of a receipt (none: it waits for one) */
  async ofReceipt(ctx: Ctx, receiptId: string) {
    const [c] = await ctx.tx.select({ id: fgQualityChecks.id, number: documents.number, status: documents.status }).from(fgQualityChecks).innerJoin(documents, eq(documents.id, fgQualityChecks.id))
      .where(and(eq(fgQualityChecks.receiptId, receiptId), sql`${documents.status} <> 'cancelled'`)).limit(1);
    return c ?? null;
  }

  /** What the check form offers for a receipt: its products' lots, the default checks, the reject reasons */
  async form(ctx: Ctx, receiptId: string) {
    const [r] = await ctx.tx.select({ r: productionReceipts, number: documents.number, status: documents.status }).from(productionReceipts).innerJoin(documents, eq(documents.id, productionReceipts.id))
      .where(eq(productionReceipts.id, receiptId)).limit(1);
    if (!r) throw new DomainError('Production Receipt not found', 404);
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, r.r.companyId));
    const lines = await ctx.tx.select({ l: productionReceiptLines, itemName: items.name, orderNumber: documents.number, categoryId: ordersReceived.categoryId }).from(productionReceiptLines)
      .innerJoin(items, eq(items.id, productionReceiptLines.itemId)).leftJoin(documents, eq(documents.id, productionReceiptLines.orderId)).leftJoin(ordersReceived, eq(ordersReceived.id, productionReceiptLines.orderId))
      .where(eq(productionReceiptLines.receiptId, receiptId)).orderBy(asc(productionReceiptLines.lineNo));
    // Only what came in as quality stock waits for its check (a category that skips QC came in usable, D7)
    const quality = r.r.receiptDocId ? new Set((await ctx.tx.execute<{ item_id: string; special_ref: string }>(sql`
      select item_id, special_ref from stock_movements where material_doc_id = ${r.r.receiptDocId} and stock_type = 'quality'`)).rows.map((m) => `${m.item_id}|${m.special_ref}`)) : new Set<string>();
    // Each product on its category's check list (ERPNext: the Item's Quality Inspection Template), else the default checks;
    // a parameter of some steps only (Glue bond: pasting) asked only when the job had one of them
    const jobOps = new Set((await ctx.tx.execute<{ operation: string }>(sql`
      select distinct o.operation from operation_cards o join documents d on d.id = o.id where o.card_id = ${r.r.cardId} and o.kind = 'step' and d.status <> 'cancelled'`)).rows.map((x) => x.operation));
    const applies = (p: QcParameter) => !p.whenOperations?.length || p.whenOperations.some((op) => jobOps.has(op));
    // The default checks only for a business with no final check list in use at all; once there are lists, a product
    // none of them covers is not inspected on hardcoded checks: its list is set up first
    const listsInUse = (await this.lists.list(ctx, { stage: 'final' })).length > 0;
    // Counts only (owner 2026-12-14, the setting): how many passed and failed, no check list
    const countsOnly = (await this.settings.get<boolean>(ctx, QC_COUNTS_ONLY, { companyId: r.r.companyId, plantId: r.r.plantId })).value !== false;
    // The receipt's lines waiting for QC, with the extra pieces beyond the order and its overs (audit 2026-12-13: they went in
    // usable, never inspected): on their product's line, or a line of their own when the receipt received none of it
    const rows = lines.filter((y) => quality.has(`${y.l.itemId}|${y.l.orderId}`)).map((y) => ({
      lineNo: y.l.lineNo, itemId: y.l.itemId, orderId: y.l.orderId, batch: y.l.batch, quantity: Number(y.l.quantity), extra: 0, itemName: y.itemName, orderNumber: y.orderNumber, categoryId: y.categoryId,
    }));
    const extras = r.r.extraDocId ? (await ctx.tx.execute<{ item_id: string; order_id: string; batch: string; q: string; item_name: string; order_number: string | null; category_id: string | null }>(sql`
      select m.item_id, m.special_ref as order_id, m.batch, sum(m.quantity) as q, i.name as item_name, od.number as order_number, o.category_id
      from stock_movements m join items i on i.id = m.item_id left join documents od on od.id = m.special_ref left join orders_received o on o.id = m.special_ref
      where m.material_doc_id = ${r.r.extraDocId} and m.stock_type = 'quality' and m.quantity > 0
      group by m.item_id, m.special_ref, m.batch, i.name, od.number, o.category_id order by i.name`)).rows : [];
    for (const [i, e] of extras.entries()) {
      const on = rows.find((x) => x.itemId === e.item_id && x.orderId === e.order_id && x.batch === e.batch);
      if (on) { on.extra += Number(e.q); on.quantity += Number(e.q); continue; }
      rows.push({ lineNo: 1000 + i, itemId: e.item_id, orderId: e.order_id, batch: e.batch, quantity: Number(e.q), extra: Number(e.q), itemName: e.item_name, orderNumber: e.order_number, categoryId: e.category_id });
    }
    const out = [];
    for (const x of rows) {
      const list = countsOnly ? null : await this.lists.listFor(ctx, { stage: 'final', categoryIds: [x.categoryId] });
      const hint = !countsOnly && !list && listsInUse ? `No final check list covers ${x.itemName}'s category: set one up under Masters › QC Check Lists (or one for any category)` : null;
      const all = countsOnly ? [] : list ? list.parameters : hint ? [] : DEFAULT_PARAMS.map((p) => ({ ...p, spec: specOf(p) }));
      const params = all.filter(applies);
      out.push({
        lineNo: x.lineNo, itemName: x.itemName, orderNumber: x.orderNumber, batch: x.batch, quantity: x.quantity, extra: x.extra, itemId: x.itemId, orderId: x.orderId,
        checkList: list ? { id: list.id, name: list.name } : null, hint,
        notApplicable: all.filter((p) => !applies(p)).map((p) => p.parameter),
        checks: params.map((p) => ({ ...p, readings: p.numeric ? [] as number[] : null, value: null, // A check by hand starts unmarked (owner 2026-11-26: an untouched one was saved as Pass)
        manual: !p.numeric && !p.expected, result: (!p.numeric && !p.expected ? undefined : 'pass') as 'pass' | undefined })),
      });
    }
    return {
      today: localToday(company.timeZone), receipt: { id: receiptId, number: r.number, status: r.status, jobId: r.r.cardId }, done: await this.ofReceipt(ctx, receiptId), countsOnly,
      lines: out,
      // A product with no check list to inspect it on (set one up first), as the in-process form's hint
      hint: out.find((l) => l.hint)?.hint ?? null,
      rejectReasons: await ctx.tx.select({ id: reasons.id, label: reasons.label }).from(reasons).where(and(eq(reasons.kind, 'qc_reject'), eq(reasons.status, 1))).orderBy(asc(reasons.label)),
    };
  }

  /** The inspection and its usage decision (SAP QA11): each product's lot split, accepted to usable, rejected to quarantine */
  async decide(ctx: Ctx, receiptId: string, input: FgCheckInput) {
    await ctx.tx.execute(sql`select id from production_receipts where id = ${receiptId} for update`);
    const form = await this.form(ctx, receiptId);
    if (form.receipt.status !== 'posted') throw new DomainError(`${form.receipt.number} is ${form.receipt.status}: only a posted receipt is inspected`, 409);
    if (form.done) throw new DomainError(`${form.receipt.number} is already inspected on ${form.done.number}`, 409);
    if (!form.lines.length) throw new DomainError(`${form.receipt.number} has nothing waiting for its QC (its category skips it, or it received no pieces)`, 409);
    if (form.hint) throw new DomainError(form.hint, 409);
    const [r] = await ctx.tx.select().from(productionReceipts).where(eq(productionReceipts.id, receiptId)).limit(1);
    // Owner 2026-11-22 (a setting, off unless said): the one who received the pieces does not pass them
    if (r.createdBy && r.createdBy === ctx.userId && (await this.settings.get<boolean>(ctx, FG_QC_NOT_BY_RECEIVER, { companyId: r.companyId, plantId: r.plantId })).value === true) {
      throw new DomainError(`You received ${form.receipt.number}: its QC is made by someone else (setting: the receiver does not inspect)`, 403);
    }
    const inspectionDate = String(input.inspectionDate || form.today).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(inspectionDate) || inspectionDate > form.today || inspectionDate < r.receiptDate) throw new DomainError(`The inspection date is between the receipt (${r.receiptDate}) and today`, 422);
    // ERPNext: a sample of at least one piece, never more than was received
    const lot = form.lines.reduce((t, l) => t + l.quantity, 0);
    // Counts only: no sample asked, every piece counted
    const sampleSize = input.sampleSize === undefined || input.sampleSize === null || (input.sampleSize as unknown) === '' ? (form.countsOnly ? lot : 1) : Number(input.sampleSize);
    if (!(Number.isInteger(sampleSize) && sampleSize >= 1)) throw new DomainError('The sample size is a whole number of pieces, 1 or more', 422);
    if (sampleSize > lot) throw new DomainError(`The sample size (${sampleSize}) is more than the ${lot} pieces received`, 422);
    const decided = [];
    for (const l of form.lines) {
      const d = (input.lines ?? []).find((x) => Number(x?.lineNo) === l.lineNo);
      // Four buckets (owner 2026-12-20, as the in-process check): what is not said is accepted
      const rework = Number(d?.rework ?? 0);
      const onHold = Number(d?.onHold ?? 0);
      const accepted = d?.accepted === undefined ? l.quantity - Number(d?.rejected ?? 0) - rework - onHold : Number(d.accepted);
      const rejected = d?.rejected === undefined ? l.quantity - accepted - rework - onHold : Number(d.rejected);
      if (![accepted, rejected, rework, onHold].every((n) => Number.isInteger(n) && n >= 0) || q3(accepted + rejected + rework + onHold - l.quantity) !== 0) {
        throw new DomainError(`${l.itemName}: accepted, rejected, rework and on hold are whole pieces that add up to the ${l.quantity} received`, 422);
      }
      let rejectReasonId: string | null = null;
      if (rejected > 0 || (rework > 0 && d?.rejectReasonId)) {
        if (!d?.rejectReasonId || !form.rejectReasons.some((x) => x.id === d.rejectReasonId)) throw new DomainError(`${l.itemName}: ${rejected} rejected: choose its QC reject reason`, 422);
        rejectReasonId = d.rejectReasonId;
      }
      const holdReason = onHold > 0 ? String(d?.holdReason ?? '').trim().slice(0, 300) : null;
      if (onHold > 0 && (holdReason as string).length < 5) throw new DomainError(`${l.itemName}: ${onHold} on hold: say why (5 characters or more)`, 422);
      // Its readings on its own check list (ERPNext: each row judged against the template; any failed, it fails)
      const given = d?.checks?.length ? d.checks : input.checks ?? [];
      const params: QcParameter[] = l.checks.map(({ parameter, numeric, min, max, expected, unit }) => ({ parameter, numeric, min, max, expected, unit }));
      const judged = form.countsOnly ? { rows: [] as QcReading[], error: null } : judgeAll(params, given.length ? given : l.checks);
      if (judged.error) throw new DomainError(`${l.itemName}: ${judged.error}`, 422);
      decided.push({ ...l, accepted, rejected, rework, onHold, holdReason, rejectReasonId, judged: judged.rows });
    }
    const failedButAccepted = decided.filter((l) => failedOf(l.judged).length > 0 && l.rejected + l.rework + l.onHold === 0);
    if (failedButAccepted.length && !input.note?.trim()) {
      throw new DomainError(`${failedButAccepted.map((l) => `${l.itemName}: ${failedOf(l.judged).map((c) => c.parameter).join(', ')} failed`).join('; ')}, and nothing is rejected: say why it is accepted (a note)`, 422);
    }
    const checks = decided[0]?.judged ?? [];

    const id = crypto.randomUUID();
    const reg = await this.docs.register(ctx, { id, docType: FQC, companyId: r.companyId, plantId: r.plantId, from: { id: receiptId, relation: 'inspected_as' } });
    const [fg] = await ctx.tx.select({ storageLocationId: sql<string>`(select b.storage_location_id from stock_movements b where b.material_doc_id in (${r.receiptDocId}, ${r.extraDocId}) and b.quantity > 0 limit 1)` }).from(productionReceipts).where(eq(productionReceipts.id, receiptId));
    const postings = [];
    const quarantine = decided.some((l) => l.rejected + l.rework > 0) ? await this.quarantineOf(ctx, r.plantId) : null;
    // Each check line's id, known before its posting: the source line of what it moves
    const checkLineIds = new Map(decided.map((l) => [l.lineNo, crypto.randomUUID()]));
    for (const l of decided) {
      const line = l;
      const from = { itemId: line.itemId, storageLocationId: fg.storageLocationId, batch: line.batch, stockType: 'quality', specialStock: 'order', specialRef: line.orderId, source: { docType: FQC, lineId: checkLineIds.get(l.lineNo) as string } };
      if (l.accepted > 0) postings.push({ movementType: 'fg_qc', ...from, quantity: l.accepted, toStockType: 'unrestricted', toSpecialStock: 'order', toSpecialRef: line.orderId });
      // Rejected and rework both wait in quarantine, blocked (rework until Start rework takes it to its rework card); on
      // hold stays quality stock until Decide hold
      if (l.rejected + l.rework > 0) postings.push({ movementType: 'fg_qc', ...from, quantity: l.rejected + l.rework, toStorageLocationId: quarantine as string, toStockType: 'blocked', toSpecialStock: 'order', toSpecialRef: line.orderId });
    }
    // All of it on hold: nothing moves yet
    const doc = postings.length ? await this.ledger.post(ctx, { postingDate: inspectionDate, reference: { docId: id }, idempotencyKey: `FQC:${id}:decision`, reason: `${reg.label}: ${form.receipt.number} inspected`, lines: postings }, { fromDocument: true }) : null;
    await ctx.tx.insert(fgQualityChecks).values({
      id, tenantId: ctx.tenantId, companyId: r.companyId, plantId: r.plantId, receiptId, cardId: r.cardId, inspectionDate, inspectorId: ctx.userId, sampleSize, checks,
      note: input.note?.trim() || null, materialDocId: doc?.id ?? null, createdBy: ctx.userId,
    });
    for (const l of decided) {
      const line = l;
      await ctx.tx.insert(fgQualityCheckLines).values({
        id: checkLineIds.get(l.lineNo) as string, tenantId: ctx.tenantId, checkId: id, lineNo: l.lineNo, orderId: line.orderId, itemId: line.itemId, batch: line.batch, quantity: String(l.quantity), accepted: String(l.accepted), rejected: String(l.rejected), rejectReasonId: l.rejectReasonId,
        rework: String(l.rework), held: String(l.onHold), holdReason: l.holdReason,
        checkListId: l.checkList?.id ?? null, checks: l.judged,
      });
    }
    return this.get(ctx, id);
  }

  /** The plant's quarantine (rejected goods are kept there, blocked) */
  private async quarantineOf(ctx: Ctx, plantId: string) {
    const q = await this.org.quarantineOf(ctx, plantId);
    if (!q) throw new DomainError('The plant has no quarantine location for rejected goods: set one up first (Organisation)', 409);
    return q.id;
  }

  /**
   * Decide hold (owner 2026-12-20, the final QC's fourth bucket): the pieces a check put on hold split, line by line, into
   * accepted (usable), rejected (quarantine, with its reason) and rework (quarantine, Start rework). Once, for all its held
   * lines; its posting is reversed with the check
   */
  async decideHold(ctx: Ctx, id: string, input: { lines?: { lineNo?: number; accepted?: number; rejected?: number; rework?: number; rejectReasonId?: string | null }[]; note?: string | null }) {
    await ctx.tx.execute(sql`select id from fg_quality_checks where id = ${id} for update`);
    const check = await this.get(ctx, id);
    if (check.status !== 'decided') throw new DomainError(`${check.number} is ${check.status}`, 409);
    if (check.job.status === 'closed') throw new DomainError(`${check.job.number} is closed: its figures are frozen. Re-open it first`, 409);
    const open = check.lines.filter((l) => l.onHold > 0);
    if (!open.length) throw new DomainError(`${check.number} has nothing on hold`, 409);
    const [c] = await ctx.tx.select().from(fgQualityChecks).where(eq(fgQualityChecks.id, id)).limit(1);
    const reasonIds = new Set((await ctx.tx.select({ id: reasons.id }).from(reasons).where(and(eq(reasons.kind, 'qc_reject'), eq(reasons.status, 1)))).map((x) => x.id));
    const rows = await ctx.tx.select().from(fgQualityCheckLines).where(eq(fgQualityCheckLines.checkId, id));
    const split = open.map((l) => {
      const d = (input.lines ?? []).find((x) => Number(x?.lineNo) === l.lineNo);
      const rejected = Number(d?.rejected ?? 0);
      const rework = Number(d?.rework ?? 0);
      const accepted = d?.accepted === undefined ? l.onHold - rejected - rework : Number(d.accepted);
      if (![accepted, rejected, rework].every((n) => Number.isInteger(n) && n >= 0) || accepted + rejected + rework !== l.onHold) {
        throw new DomainError(`${l.itemName}: accepted, rejected and rework are whole pieces that add up to the ${l.onHold} on hold`, 422);
      }
      if (rejected > 0 && (!d?.rejectReasonId || !reasonIds.has(d.rejectReasonId))) throw new DomainError(`${l.itemName}: ${rejected} rejected: choose its QC reject reason`, 422);
      return { l, row: rows.find((r) => r.lineNo === l.lineNo) as typeof rows[number], accepted, rejected, rework, rejectReasonId: rejected > 0 ? d?.rejectReasonId ?? null : null };
    });
    const [fg] = await ctx.tx.select({ storageLocationId: sql<string>`(select b.storage_location_id from stock_movements b join production_receipts r on b.material_doc_id in (r.receipt_doc_id, r.extra_doc_id) where r.id = ${c.receiptId} and b.quantity > 0 limit 1)` }).from(fgQualityChecks).where(eq(fgQualityChecks.id, id));
    const quarantine = split.some((x) => x.rejected + x.rework > 0) ? await this.quarantineOf(ctx, c.plantId) : null;
    const postings = [];
    for (const x of split) {
      const from = { itemId: x.row.itemId, storageLocationId: fg.storageLocationId, batch: x.row.batch, stockType: 'quality', specialStock: 'order', specialRef: x.row.orderId, source: { docType: FQC, lineId: x.row.id } };
      if (x.accepted > 0) postings.push({ movementType: 'fg_qc', ...from, quantity: x.accepted, toStockType: 'unrestricted', toSpecialStock: 'order', toSpecialRef: x.row.orderId });
      if (x.rejected + x.rework > 0) postings.push({ movementType: 'fg_qc', ...from, quantity: x.rejected + x.rework, toStorageLocationId: quarantine as string, toStockType: 'blocked', toSpecialStock: 'order', toSpecialRef: x.row.orderId });
    }
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, c.companyId));
    const doc = await this.ledger.post(ctx, { postingDate: localToday(company.timeZone), reference: { docId: id }, idempotencyKey: `FQC:${id}:hold`, reason: `${check.number}: its pieces on hold decided`, lines: postings }, { fromDocument: true });
    const at = new Date();
    for (const x of split) {
      await ctx.tx.update(fgQualityCheckLines).set({
        accepted: String(Number(x.row.accepted) + x.accepted), rejected: String(Number(x.row.rejected) + x.rejected), rework: String(Number(x.row.rework) + x.rework),
        rejectReasonId: x.row.rejectReasonId ?? x.rejectReasonId, holdDecidedAt: at,
      }).where(eq(fgQualityCheckLines.id, x.row.id));
    }
    await ctx.tx.update(fgQualityChecks).set({ holdDocId: doc.id, holdDecidedBy: ctx.userId, holdNote: String(input.note ?? '').trim().slice(0, 500) || null }).where(eq(fgQualityChecks.id, id));
    return this.get(ctx, id);
  }

  /** One check as its page shows it */
  async get(ctx: Ctx, id: string) {
    const [c] = await ctx.tx.select({ c: fgQualityChecks, number: documents.number, status: documents.status, inspector: users.name }).from(fgQualityChecks)
      .innerJoin(documents, eq(documents.id, fgQualityChecks.id)).leftJoin(users, eq(users.id, fgQualityChecks.inspectorId)).where(eq(fgQualityChecks.id, id)).limit(1);
    if (!c) throw new DomainError('FG Quality Check not found', 404);
    const [receipt, job] = await Promise.all([this.docs.get(ctx, c.c.receiptId), this.docs.get(ctx, c.c.cardId)]);
    const lines = await ctx.tx.select({ l: fgQualityCheckLines, itemName: items.name, orderNumber: documents.number, reason: reasons.label, listName: sql<string | null>`(select q.name from qc_check_lists q where q.id = ${qualified(fgQualityCheckLines.checkListId)})` }).from(fgQualityCheckLines)
      .innerJoin(items, eq(items.id, fgQualityCheckLines.itemId)).leftJoin(documents, eq(documents.id, fgQualityCheckLines.orderId)).leftJoin(reasons, eq(reasons.id, fgQualityCheckLines.rejectReasonId))
      .where(eq(fgQualityCheckLines.checkId, id)).orderBy(asc(fgQualityCheckLines.lineNo));
    // A check before check lists kept one list for the receipt: its products show that one
    // Rework started of each line: its rework cards' pieces (Start rework)
    const started = (await ctx.tx.execute<{ item_id: string; order_id: string; batch: string; q: string }>(sql`
      select o.rework_of->>'itemId' as item_id, o.rework_of->>'orderId' as order_id, o.rework_of->>'batch' as batch, sum(o.planned_in) as q
      from operation_cards o join documents d on d.id = o.id and d.status <> 'cancelled' where o.kind = 'rework' and o.rework_of->>'checkId' = ${id}::text group by 1, 2, 3`)).rows;
    const out = lines.map((x) => ({
      lineNo: x.l.lineNo, itemName: x.itemName, orderNumber: x.orderNumber, batch: x.l.batch, quantity: Number(x.l.quantity), accepted: Number(x.l.accepted), rejected: Number(x.l.rejected), rejectReason: x.reason,
      // Four buckets (owner 2026-12-20): to rework (and how much of it started), on hold (and whether it is decided)
      rework: Number(x.l.rework), reworkStarted: Number(started.find((s) => s.item_id === x.l.itemId && s.order_id === x.l.orderId && s.batch === x.l.batch)?.q ?? 0),
      held: Number(x.l.held), holdReason: x.l.holdReason, onHold: x.l.holdDecidedAt ? 0 : Number(x.l.held), holdDecidedAt: x.l.holdDecidedAt,
      checkListName: x.listName, checks: (x.l.checks ?? c.c.checks ?? []).map((r) => ({ ...r, spec: specOf({ numeric: false, ...r } as QcParameter) })),
    }));
    return {
      id, number: c.number, status: c.status, inspectionDate: c.c.inspectionDate, inspector: c.inspector, sampleSize: c.c.sampleSize, checks: c.c.checks, note: c.c.note, at: c.c.createdAt,
      receipt: { id: c.c.receiptId, number: receipt.label }, job: { id: c.c.cardId, number: job.label, status: job.status },
      lines: out, totals: { quantity: out.reduce((t, l) => t + l.quantity, 0), accepted: out.reduce((t, l) => t + l.accepted, 0), rejected: out.reduce((t, l) => t + l.rejected, 0), rework: out.reduce((t, l) => t + l.rework, 0), onHold: out.reduce((t, l) => t + l.onHold, 0) },
      holdNote: c.c.holdNote,
      // The rework cards made of its rejected pieces (F11)
      reworks: (await ctx.tx.execute<{ id: string; number: string; status: string; quantity: string }>(sql`
        select o.id, d.number, d.status, o.planned_in as quantity from operation_cards o join documents d on d.id = o.id where o.kind = 'rework' and o.rework_of->>'checkId' = ${id}::text order by o.created_at`)).rows
        .map((r) => ({ ...r, quantity: Number(r.quantity) })),
    };
  }

  /** Cancelled with a reason while its stock is untouched: the pieces are quality stock again, waiting for their QC */
  async cancel(ctx: Ctx, id: string, reason: string) {
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Say why the check is cancelled (at least ${MIN_REASON} characters)`, 422);
    const [c] = await ctx.tx.select().from(fgQualityChecks).where(eq(fgQualityChecks.id, id)).limit(1);
    if (!c) throw new DomainError('FG Quality Check not found', 404);
    const doc = await this.docs.get(ctx, id);
    if (doc.status === 'cancelled') throw new DomainError(`${doc.label} is already cancelled`, 409);
    const job = await this.docs.get(ctx, c.cardId);
    if (job.status === 'closed') throw new DomainError(`${job.label} is closed: its figures are frozen. Re-open it first`, 409);
    if (c.holdDocId) await this.ledger.reverse(ctx, c.holdDocId, `${doc.label} cancelled: ${why}`, { fromDocument: true });
    if (c.materialDocId) await this.ledger.reverse(ctx, c.materialDocId, `${doc.label} cancelled: ${why}`, { fromDocument: true });
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    return this.get(ctx, id);
  }

  /**
   * FG Quality Checks: the receipts waiting for one (all of them, oldest first: the step's next action), then a page of the
   * checks made (owner 2026-11-17: the Job Sheet style list, `data` and `pagination`). One status (?status=) or several (the
   * list's tabs); none: all of them. ?q= a receipt's or a check's number, or its job's
   */
  async list(ctx: Ctx, input: { plantIds: string[]; status?: string | null; statuses?: string[] | null; q?: string | null; sort?: string | null; page?: number; limit?: number }) {
    const shown = ['decided', 'cancelled'];
    const several = (input.statuses ?? []).filter((x) => shown.includes(x));
    const statuses = several.length ? several : input.status && shown.includes(input.status) ? [input.status] : shown;
    const scope = input.plantIds.length ? inArray(productionReceipts.plantId, input.plantIds) : sql`false`;
    const page = Math.max(1, Math.floor(input.page ?? 1));
    const limit = Math.min(200, Math.max(1, Math.floor(input.limit ?? 25)));
    const q = input.q?.trim();
    const like = q ? `%${q.replace(/[%_\\]/g, '\\$&')}%` : null;
    const jobNo = sql`(select d2.number from documents d2 where d2.id = ${qualified(productionReceipts.cardId)})`;
    const waiting = await ctx.tx.select({ id: productionReceipts.id, number: documents.number, jobId: productionReceipts.cardId, jobNumber: sql<string>`${jobNo}`, receiptDate: productionReceipts.receiptDate,
      pieces: sql<string>`(select coalesce(sum(l.quantity), 0) from production_receipt_lines l where l.receipt_id = ${qualified(productionReceipts.id)}) + ${qualified(productionReceipts.extraPieces)}` })
      .from(productionReceipts).innerJoin(documents, eq(documents.id, productionReceipts.id))
      .where(and(eq(documents.status, 'posted'), scope, sql`(exists (select 1 from production_receipt_lines l where l.receipt_id = ${qualified(productionReceipts.id)}) or ${qualified(productionReceipts.extraPieces)} > 0)`,
        sql`not exists (select 1 from fg_quality_checks c join documents cd on cd.id = c.id where c.receipt_id = ${qualified(productionReceipts.id)} and cd.status <> 'cancelled')`,
        sql`exists (select 1 from stock_movements m where m.material_doc_id in (${qualified(productionReceipts.receiptDocId)}, ${qualified(productionReceipts.extraDocId)}) and m.stock_type = 'quality')`,
        like ? sql`(${documents.number} ilike ${like} or ${jobNo} ilike ${like})` : undefined))
      .orderBy(asc(productionReceipts.receiptDate)).limit(200);
    const checkJob = sql`(select d2.number from documents d2 where d2.id = ${qualified(fgQualityChecks.cardId)})`;
    const checkReceipt = sql`(select d3.number from documents d3 where d3.id = ${qualified(fgQualityChecks.receiptId)})`;
    const where = and(input.plantIds.length ? inArray(fgQualityChecks.plantId, input.plantIds) : sql`false`, inArray(documents.status, statuses),
      like ? sql`(${documents.number} ilike ${like} or ${checkJob} ilike ${like} or ${checkReceipt} ilike ${like})` : undefined);
    const done = await ctx.tx.select({ id: fgQualityChecks.id, number: documents.number, status: documents.status, checkStatus: documents.status, receiptId: fgQualityChecks.receiptId,
      receiptNumber: sql<string>`${checkReceipt}`, jobId: fgQualityChecks.cardId, jobNumber: sql<string>`${checkJob}`,
      // A closed job's check is frozen: its list's Edit is greyed out
      jobStatus: sql<string>`(select d4.status from documents d4 where d4.id = ${qualified(fgQualityChecks.cardId)})`, inspectionDate: fgQualityChecks.inspectionDate,
      accepted: sql<string>`(select coalesce(sum(l.accepted), 0) from fg_quality_check_lines l where l.check_id = ${qualified(fgQualityChecks.id)})`,
      rejected: sql<string>`(select coalesce(sum(l.rejected), 0) from fg_quality_check_lines l where l.check_id = ${qualified(fgQualityChecks.id)})`,
      rework: sql<string>`(select coalesce(sum(l.rework), 0) from fg_quality_check_lines l where l.check_id = ${qualified(fgQualityChecks.id)})`,
      onHold: sql<string>`(select coalesce(sum(l.held), 0) from fg_quality_check_lines l where l.check_id = ${qualified(fgQualityChecks.id)} and l.hold_decided_at is null)` })
      .from(fgQualityChecks).innerJoin(documents, eq(documents.id, fgQualityChecks.id)).where(where)
      .orderBy(...sortOf(input.sort, { number: documents.number, inspectionDate: fgQualityChecks.inspectionDate, createdAt: fgQualityChecks.createdAt, status: documents.status, jobNumber: checkJob, receiptNumber: checkReceipt }, [desc(fgQualityChecks.createdAt), desc(fgQualityChecks.id)]))
      .limit(limit).offset((page - 1) * limit);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(fgQualityChecks).innerJoin(documents, eq(documents.id, fgQualityChecks.id)).where(where);
    return {
      waiting: waiting.map((w) => ({ ...w, pieces: Number(w.pieces) })),
      data: done.map((d) => ({ ...d, accepted: Number(d.accepted), rejected: Number(d.rejected), rework: Number(d.rework), onHold: Number(d.onHold) })),
      pagination: { total, page, limit, totalPages: Math.ceil(total / limit), hasNextPage: page * limit < total, hasPrevPage: page > 1 },
    };
  }
}
