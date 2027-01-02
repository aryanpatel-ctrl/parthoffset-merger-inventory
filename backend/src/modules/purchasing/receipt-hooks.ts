import { Injectable } from '@nestjs/common';
import { Ctx } from '../../db/db.service';

/** A batch a PO line's goods came in, on a GRN (stock units) */
export interface ReceivedLot { batch: string; receivedOn: string; grnNumber: string; quantity: number }

export interface Arrived { lines: Map<string, number>; atGate: Set<string> }

/** What receiving knows that purchasing asks about: what its open GRNs receive, whose goods went back on a debit note */
export interface ReceiptFigures {
  /** PO line → what the PO's GRNs not yet posted (a draft or at QC) are receiving, in stock units */
  inOpenGrns(ctx: Ctx, poId: string): Promise<Map<string, number>>;
  /** PO line → what open purchase returns still owe on it (the supplier replaces it or debits it), in stock units, with their numbers */
  owedOnReturns(ctx: Ctx, poId: string): Promise<Map<string, { quantity: number; numbers: string[] }>>;
  /** The suppliers whose goods for these MR lines went back on a debit note */
  debitedSuppliers(ctx: Ctx, mrLineIds: string[]): Promise<Set<string>>;
  /** PO line → the batches its goods came in, in receipt order (a job's own lots: owner 2026-11-17) */
  receivedLots(ctx: Ctx, poLineIds: string[]): Promise<Map<string, ReceivedLot[]>>;
  /** The numbers of the gate entries still open for a PO (goods at the gate, not received yet) */
  openGateEntries(ctx: Ctx, poId: string): Promise<string[]>;
  /** Of these POs, what is here already and not received yet: PO line → its open GRNs' quantity (stock units), and the POs with an open gate entry */
  arrivedOn(ctx: Ctx, poIds: string[]): Promise<Arrived>;
}

/**
 * Where purchasing asks receiving without knowing it (ARCHITECTURE.md: a lower module asks through a hook): closing a
 * PO short leaves what its open GRNs receive, what its open returns still owe and its gate entries not received yet; an earlier quote is never offered from a supplier whose goods for the need
 * went back on a debit note. Receiving provides them (ReceivingModule); none provided: nothing is being received or
 * was debited.
 */
@Injectable()
export class ReceiptHooks implements ReceiptFigures {
  private source: ReceiptFigures | null = null;

  provide(source: ReceiptFigures): void {
    if (this.source) throw new Error('Receipt figures are provided twice');
    this.source = source;
  }

  inOpenGrns(ctx: Ctx, poId: string) { return this.source ? this.source.inOpenGrns(ctx, poId) : Promise.resolve(new Map<string, number>()); }
  owedOnReturns(ctx: Ctx, poId: string) { return this.source ? this.source.owedOnReturns(ctx, poId) : Promise.resolve(new Map<string, { quantity: number; numbers: string[] }>()); }
  debitedSuppliers(ctx: Ctx, mrLineIds: string[]) { return this.source ? this.source.debitedSuppliers(ctx, mrLineIds) : Promise.resolve(new Set<string>()); }
  receivedLots(ctx: Ctx, poLineIds: string[]) { return this.source ? this.source.receivedLots(ctx, poLineIds) : Promise.resolve(new Map<string, ReceivedLot[]>()); }
  openGateEntries(ctx: Ctx, poId: string) { return this.source ? this.source.openGateEntries(ctx, poId) : Promise.resolve<string[]>([]); }
  arrivedOn(ctx: Ctx, poIds: string[]) { return this.source ? this.source.arrivedOn(ctx, poIds) : Promise.resolve<Arrived>({ lines: new Map(), atGate: new Set() }); }
}
