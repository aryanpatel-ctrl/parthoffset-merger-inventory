import { Injectable } from '@nestjs/common';
import { Ctx } from '../../db/db.service';

/** A batch goods bought for an MR line came in (its PO line's GRN), in stock units */
export interface LotReceived { batch: string; receivedOn: string; grnNumber: string; quantity: number }

/** One open purchasing document's quantity of an item */
export interface ItemOnDoc { itemId: string; docId: string; number: string; q: number; expectedOn?: string | null; /** Past its delivery date and not at the gate: not in q */ late?: number }

/** An open RFQ or PO line still buying for an MR line: what is not yet ordered (RFQ) or not yet received (PO), in its own unit */
export interface OpenBuyingLine { docType: 'RFQ' | 'PO'; docId: string; number: string; lineId: string; lineNo: number; mrLineId: string; itemName: string; open: number; uom: string }

/**
 * What purchasing has for MR lines and items (SAP: a requisition's follow-on documents), as the MR and the projected
 * stock show it: in open RFQs and reviews, on POs, received, ordered (stock units), the buying documents, a re-order
 * MR's cover; per item, the open POs and RFQs of a company
 */
export interface ProcurementFigures {
  inRfq(ctx: Ctx, mrLineIds: string[], exceptRfqId?: string): Promise<Map<string, number>>;
  onOrder(ctx: Ctx, mrLineIds: string[]): Promise<Map<string, number>>;
  received(ctx: Ctx, mrLineIds: string[]): Promise<Map<string, number>>;
  /** MR line → the batches what was bought for it came in, in receipt order (its own lots: owner 2026-11-17) */
  receivedLots(ctx: Ctx, mrLineIds: string[]): Promise<Map<string, LotReceived[]>>;
  ordered(ctx: Ctx, mrLineIds: string[]): Promise<Map<string, number>>;
  buyingDocs(ctx: Ctx, mrLineIds: string[]): Promise<Map<string, string[]>>;
  /** The open RFQ and PO lines buying for these MR lines, line by line */
  openLines(ctx: Ctx, mrLineIds: string[]): Promise<OpenBuyingLine[]>;
  reorderCover(ctx: Ctx, mrLineIds: string[]): Promise<Map<string, number>>;
  onOrderOfItems(ctx: Ctx, companyId: string, itemIds: string[]): Promise<ItemOnDoc[]>;
  inRfqOfItems(ctx: Ctx, companyId: string, itemIds: string[]): Promise<ItemOnDoc[]>;
  /** What open POs and RFQs of a plant bring with no job line behind them (an advance purchase, a direct PO) */
  spareSupply(ctx: Ctx, plantId: string, itemIds: string[]): Promise<ItemOnDoc[]>;
}

/**
 * Where stock reads purchasing's figures without knowing purchasing (ARCHITECTURE.md: a lower module asks through a
 * hook; SAP: the requisition reads its follow-on documents through the document flow). Purchasing provides them
 * (PurchasingModule); none provided: nothing is being bought.
 */
@Injectable()
export class ProcurementHooks implements ProcurementFigures {
  private source: ProcurementFigures | null = null;

  provide(source: ProcurementFigures): void {
    if (this.source) throw new Error('Procurement figures are provided twice');
    this.source = source;
  }

  inRfq(ctx: Ctx, mrLineIds: string[], exceptRfqId?: string) { return this.source ? this.source.inRfq(ctx, mrLineIds, exceptRfqId) : Promise.resolve(new Map<string, number>()); }
  onOrder(ctx: Ctx, mrLineIds: string[]) { return this.source ? this.source.onOrder(ctx, mrLineIds) : Promise.resolve(new Map<string, number>()); }
  received(ctx: Ctx, mrLineIds: string[]) { return this.source ? this.source.received(ctx, mrLineIds) : Promise.resolve(new Map<string, number>()); }
  receivedLots(ctx: Ctx, mrLineIds: string[]) { return this.source ? this.source.receivedLots(ctx, mrLineIds) : Promise.resolve(new Map<string, LotReceived[]>()); }
  ordered(ctx: Ctx, mrLineIds: string[]) { return this.source ? this.source.ordered(ctx, mrLineIds) : Promise.resolve(new Map<string, number>()); }
  buyingDocs(ctx: Ctx, mrLineIds: string[]) { return this.source ? this.source.buyingDocs(ctx, mrLineIds) : Promise.resolve(new Map<string, string[]>()); }
  openLines(ctx: Ctx, mrLineIds: string[]) { return this.source ? this.source.openLines(ctx, mrLineIds) : Promise.resolve([] as OpenBuyingLine[]); }
  reorderCover(ctx: Ctx, mrLineIds: string[]) { return this.source ? this.source.reorderCover(ctx, mrLineIds) : Promise.resolve(new Map<string, number>()); }
  onOrderOfItems(ctx: Ctx, companyId: string, itemIds: string[]) { return this.source ? this.source.onOrderOfItems(ctx, companyId, itemIds) : Promise.resolve([] as ItemOnDoc[]); }
  inRfqOfItems(ctx: Ctx, companyId: string, itemIds: string[]) { return this.source ? this.source.inRfqOfItems(ctx, companyId, itemIds) : Promise.resolve([] as ItemOnDoc[]); }
  spareSupply(ctx: Ctx, plantId: string, itemIds: string[]) { return this.source ? this.source.spareSupply(ctx, plantId, itemIds) : Promise.resolve([] as ItemOnDoc[]); }
}
