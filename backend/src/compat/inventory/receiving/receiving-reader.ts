import type { DnReplacement } from './old-receiving';
import { Injectable } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { AuditService } from '../../../core/audit/audit.service';
import { DocumentService } from '../../../core/documents/documents.service';
import type { Ctx } from '../../../db/db.service';
import { documents, grnInspectionLines, grnInspections, grnLines, grns, items, purchaseReturnLines, storageLocations } from '../../../db/schema';
import { DebitNoteService } from '../../../modules/receiving/debit-note.service';
import { toReturn } from '../../../modules/receiving/domain/return-rules';
import { GrnService } from '../../../modules/receiving/grn.service';
import { GateEntryService } from '../../../modules/receiving/gate-entry.service';
import { PoService } from '../../../modules/purchasing/po.service';
import { paperSpecs } from '../../../modules/inventory-desk/item-views';
import { PurchaseReturnService } from '../../../modules/receiving/purchase-return.service';
import { itemRows, L, people, supplierRefs } from '../shared';
import { oldPoStatus } from '../po/old-po';
import { factorOf, Grn, HistoryRow, mergedPo, oldDebitNote, oldGrn, oldGrnStatus, oldReturn, Pr, round6, countedInSheets } from './old-receiving';

/**
 * Reads a receiving document and what its current-app shape needs besides it (the PO, the people and supplier as
 * populated refs, the item types, the return a QC made, the landed rates for the stock value, the record times): the
 * platform's services and plain lookups only, in the caller's transaction
 */
@Injectable()
export class ReceivingReader {
  constructor(
    private readonly grns: GrnService,
    private readonly pos: PoService,
    private readonly returns: PurchaseReturnService,
    private readonly debitNotes: DebitNoteService,
    private readonly docs: DocumentService,
    private readonly audit: AuditService,
    private readonly gates: GateEntryService,
  ) {}

  history(ctx: Ctx, docId: string): Promise<HistoryRow[]> {
    return this.audit.history(ctx, docId) as Promise<HistoryRow[]>;
  }

  /** The GRN as the current app's GET /grn/:id (and the platform GRN, for the caller's checks) */
  async grn(ctx: Ctx, grnId: string, got?: Grn) {
    const grn = got ?? await this.grns.get(ctx, grnId);
    // Its POs as one (a GRN of several POs of the supplier: their numbers and lines together)
    const pos = await Promise.all(grn.poIds.map((id) => this.pos.get(ctx, id)));
    const po = mergedPo(pos);
    const [times] = await ctx.tx.select({ createdAt: grns.createdAt, updatedAt: grns.updatedAt }).from(grns).where(eq(grns.id, grnId));
    const qc = grn.inspection ? { at: grn.inspection.recordedAt } : null;
    const [loc] = await ctx.tx.select({ code: storageLocations.code }).from(storageLocations).where(eq(storageLocations.id, grn.storageLocationId));
    // Its purchase return whatever the GRN's status now (a GRN cancelled keeps it: cancelled with it, shown as such)
    const pr = await this.returns.ofGrn(ctx, grnId);
    const landed = grn.status === 'qc_done' ? new Map((await Promise.all(pos.map((p) => this.pos.landedRates(ctx, p)))).flatMap((m) => [...m])) : null;
    const cancelReason = grn.status === 'cancelled' ? ([...await this.history(ctx, grnId)].reverse().find((h) => h.action === 'cancel')?.reason ?? null) : null;
    const types = await itemRows(ctx, grn.lines.map((l) => l.itemId));
    const specs = await paperSpecs(ctx, [...types.keys()]);
    const gate = grn.gateEntryId ? await this.gates.get(ctx, grn.gateEntryId) : null;
    const prHistory = pr ? await this.history(ctx, pr.id) : [];
    const old = oldGrn(grn, {
      po, specs, itemTypes: new Map([...types].map(([id, r]) => [id, r.itemType])), people: await people(ctx, [grn.createdBy, grn.sentToQcBy, grn.inspection?.inspectedBy, grn.postedBy, ...prHistory.map((h) => h.userId as string)]),
      supplier: (await supplierRefs(ctx, [grn.supplierId])).get(grn.supplierId) ?? null, location: { code: loc?.code ?? null }, pr, landed,
      createdAt: times?.createdAt ?? null, updatedAt: times?.updatedAt ?? null, qcAt: qc?.at ?? null, cancelReason, gate, prHistory,
    });
    return { grn, po, pr, old };
  }

  /** The gate entries the GRN list's rows came in by: { _id, gateEntryNumber } per GRN (none: not in the map) */
  async gateEntriesOf(ctx: Ctx, grnIds: string[]) {
    const out = new Map<string, { _id: string; gateEntryNumber: string | null }>();
    if (!grnIds.length) return out;
    const rows = await ctx.tx.select({ id: grns.id, gateId: grns.gateEntryId, number: documents.number }).from(grns).innerJoin(documents, eq(documents.id, grns.gateEntryId)).where(inArray(grns.id, grnIds));
    for (const r of rows) if (r.gateId) out.set(r.id, { _id: L(r.gateId) as string, gateEntryNumber: r.number });
    return out;
  }

  /** The lines of the GRN list's rows (count, quantities in the PO's unit, the QC result): one query for the page */
  async grnRowItems(ctx: Ctx, grnIds: string[]) {
    const out = new Map<string, Record<string, unknown>[]>();
    if (!grnIds.length) return out;
    const rows = await ctx.tx.select({ l: grnLines, itemName: items.name, itemType: items.itemType, stockUom: items.stockUom, qc: grnInspectionLines }).from(grnLines)
      .innerJoin(items, eq(items.id, grnLines.itemId)).innerJoin(grns, eq(grns.id, grnLines.grnId))
      // The GRN's own QC: its current round (a reset QC is kept, not shown)
      .leftJoin(grnInspections, and(eq(grnInspections.grnId, grnLines.grnId), eq(grnInspections.round, grns.qcRound)))
      .leftJoin(grnInspectionLines, and(eq(grnInspectionLines.grnLineId, grnLines.id), eq(grnInspectionLines.inspectionId, grnInspections.id)))
      .where(inArray(grnLines.grnId, grnIds)).orderBy(grnLines.grnId, grnLines.lineNo);
    for (const { l, itemName, itemType, stockUom, qc } of rows) {
      const list = out.get(l.grnId) ?? [];
      if (countedInSheets(stockUom, l.uom)) {
        const counted = Number(l.countedStock ?? l.receivedStock);
        const accepted = Number(qc?.acceptedStock ?? 0);
        list.push({
          _id: l.id, itemName, itemType, unit: stockUom, receivedQty: counted, acceptedQty: qc ? (accepted > 0 ? accepted + counted - Number(l.receivedStock) : 0) : counted,
          rejectedQty: qc ? Number(qc.rejectedStock) : 0, batchNumber: l.supplierBatch || null, expiryDate: l.expiryDate,
        });
        out.set(l.grnId, list);
        continue;
      }
      const f = factorOf({ quantity: Number(l.quantity), receivedStock: Number(l.receivedStock) });
      list.push({
        _id: l.id, itemName, itemType, unit: l.uom, receivedQty: Number(l.quantity), acceptedQty: qc ? round6(Number(qc.acceptedStock) / f) : Number(l.quantity),
        rejectedQty: qc ? round6(Number(qc.rejectedStock) / f) : 0, batchNumber: l.supplierBatch || null, expiryDate: l.expiryDate,
      });
      out.set(l.grnId, list);
    }
    return out;
  }

  /** The purchase return list rows' lines: what is still to go back, in the GRN line's unit */
  async returnRowItems(ctx: Ctx, returnIds: string[]) {
    const out = new Map<string, Record<string, unknown>[]>();
    if (!returnIds.length) return out;
    const rows = await ctx.tx.select({ l: purchaseReturnLines, itemName: items.name, stockUom: items.stockUom, quantity: grnLines.quantity, receivedStock: grnLines.receivedStock, uom: grnLines.uom }).from(purchaseReturnLines)
      .innerJoin(items, eq(items.id, purchaseReturnLines.itemId)).innerJoin(grnLines, eq(grnLines.id, purchaseReturnLines.grnLineId))
      .where(inArray(purchaseReturnLines.returnId, returnIds)).orderBy(purchaseReturnLines.returnId, purchaseReturnLines.lineNo);
    for (const r of rows) {
      const sheets = countedInSheets(r.stockUom, r.uom);
      const f = sheets ? 1 : factorOf({ quantity: Number(r.quantity), receivedStock: Number(r.receivedStock) });
      const state = {
        rejected: Number(r.l.rejectedStock), kept: Number(r.l.keptStock), retestOpen: Number(r.l.retestStock), retestPassed: Number(r.l.retestPassedStock),
        scrapped: Number(r.l.scrappedStock), returned: Number(r.l.returnedStock), debited: Number(r.l.debitedStock),
      };
      const list = out.get(r.l.returnId) ?? [];
      list.push({ _id: r.l.id, itemName: r.itemName, unit: sheets ? r.stockUom : r.uom, rejectedQty: round6(state.rejected / f), returnQty: round6(toReturn(state) / f) });
      out.set(r.l.returnId, list);
    }
    return out;
  }

  /** The re-order MR a return's debit note raised (its document flow), if any */
  /**
   * The re-order MR the return's debit note made (its own reordered_as link; the document flow's first MR is the one
   * the goods were bought for, robustness check 2026-11-03)
   */
  private async reorderOf(ctx: Ctx, prId: string) {
    const mr = (await this.docs.successorsOf(ctx, [prId], 'reordered_as')).find((f) => f.docType === 'MR');
    return mr ? { id: mr.id, number: mr.label, status: mr.status } : null;
  }

  /** The purchase return as the current app's GET /purchase-return/:id/full */
  async pr(ctx: Ctx, prId: string, got?: Pr) {
    const pr = got ?? await this.returns.get(ctx, prId);
    const [grn, po, dn] = [await this.grns.get(ctx, pr.grnId), await this.pos.get(ctx, pr.poId), pr.debitNoteId ? await this.debitNotes.get(ctx, pr.debitNoteId) : null];
    const charges = pr.decision ? null : await this.returns.debitNoteCharges(ctx, prId);
    const types = await itemRows(ctx, pr.lines.map((l) => l.itemId));
    const history = await this.history(ctx, prId);
    const old = oldReturn(pr, {
      discounts: await this.debitNotes.discountsOf(ctx, prId),
      grn, po, dn, reorderMr: pr.debitNoteId ? await this.reorderOf(ctx, prId) : null, people: await people(ctx, [pr.createdBy, pr.sentBy, pr.decisionBy, ...history.map((h) => h.userId as string)]), history,
      supplier: (await supplierRefs(ctx, [pr.supplierId])).get(pr.supplierId) ?? null, itemTypes: new Map([...types].map(([id, r]) => [id, r.itemType])),
      charges: charges ? { amount: charges.amount, gstPercent: charges.gstPercent } : null,
    });
    return { pr, grn, old };
  }

  /** The debit note as the current app's GET /debit-note/:id */
  async dn(ctx: Ctx, dnId: string) {
    const dn = await this.debitNotes.get(ctx, dnId);
    const pr = await this.returns.get(ctx, dn.returnId);
    const grn = await this.grns.get(ctx, pr.grnId);
    return { dn, old: oldDebitNote(dn, { pr, grn, people: await people(ctx, [dn.createdBy, dn.settledBy]), replacement: dn.isDiscount ? null : await this.replacementOf(ctx, pr.id) }) };
  }

  /**
   * The re-order MR a debit note's return was bought again by (debit-note global flow) and what came of it: its RFQs,
   * POs and GRNs (the documents made from it, never the original's), for the debit note's side panel
   */
  private async replacementOf(ctx: Ctx, prId: string): Promise<DnReplacement | null> {
    const mr = await this.reorderOf(ctx, prId);
    if (!mr) return null;
    const after = (await this.docs.flow(ctx, mr.id)).filter((f) => f.depth > 0);
    const of = (type: string) => after.filter((f) => f.docType === type);
    return {
      requisition: { _id: L(mr.id), requisitionNo: mr.number, mrStatus: mr.status },
      rfqs: of('RFQ').map((f) => ({ _id: L(f.id), rfqNumber: f.label, rfqStatus: f.status })),
      purchaseOrders: of('PO').map((f) => ({ _id: L(f.id), poNumber: f.label, poStatus: oldPoStatus(f.status), supplierName: null })),
      grns: of('GRN').map((f) => ({ _id: L(f.id), grnNumber: f.label, grnStatus: oldGrnStatus(f.status) })),
    };
  }
}
