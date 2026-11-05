import { Injectable } from '@nestjs/common';
import { Ctx } from '../../db/db.service';

/** What receiving knows that purchasing asks about: what its open GRNs receive, whose goods went back on a debit note */
export interface ReceiptFigures {
  /** PO line → what the PO's GRNs not yet posted (a draft or at QC) are receiving, in stock units */
  inOpenGrns(ctx: Ctx, poId: string): Promise<Map<string, number>>;
  /** PO line → what open purchase returns still owe on it (the supplier replaces it or debits it), in stock units, with their numbers */
  owedOnReturns(ctx: Ctx, poId: string): Promise<Map<string, { quantity: number; numbers: string[] }>>;
  /** The suppliers whose goods for these MR lines went back on a debit note */
  debitedSuppliers(ctx: Ctx, mrLineIds: string[]): Promise<Set<string>>;
}

/**
 * Where purchasing asks receiving without knowing it (ARCHITECTURE.md: a lower module asks through a hook): closing a
 * PO short leaves what its open GRNs receive and what its open returns still owe; an earlier quote is never offered from a supplier whose goods for the need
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
}
