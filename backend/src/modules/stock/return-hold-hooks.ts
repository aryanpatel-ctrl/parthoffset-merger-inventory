import { Injectable } from '@nestjs/common';
import { Ctx } from '../../db/db.service';

/** A lot of blocked stock (item, storage location, batch) */
export interface BlockedLot { itemId: string; storageLocationId: string; batch: string }
/** What of it purchase returns not closed still hold, and their numbers */
export interface HeldForReturns { quantity: number; numbers: string[] }

/**
 * Where stock asks how much of a blocked lot is held for purchase returns (a transfer or an adjustment may not take it)
 * without knowing receiving (ARCHITECTURE.md: a lower module asks through a hook). Receiving provides it
 * (ReceivingModule); none provided: nothing is held.
 */
@Injectable()
export class ReturnHoldHooks {
  // Several lots in one ask (a list of held lots is one query, not one per lot), answered in the order asked
  private source: ((ctx: Ctx, lots: BlockedLot[]) => Promise<HeldForReturns[]>) | null = null;
  // The supplier a batch came from (its last GRN not cancelled), for a Lot Quality Hold's supplier complaint
  private supplier: ((ctx: Ctx, lot: { companyId: string; itemId: string; batch: string }) => Promise<string | null>) | null = null;

  provideSupplier(source: (ctx: Ctx, lot: { companyId: string; itemId: string; batch: string }) => Promise<string | null>): void {
    if (this.supplier) throw new Error('The supplier of a batch is provided twice');
    this.supplier = source;
  }

  /** The supplier a batch came from; none provided (or never received on a GRN): null */
  supplierOf(ctx: Ctx, lot: { companyId: string; itemId: string; batch: string }): Promise<string | null> {
    return this.supplier ? this.supplier(ctx, lot) : Promise.resolve(null);
  }

  provide(source: (ctx: Ctx, lots: BlockedLot[]) => Promise<HeldForReturns[]>): void {
    if (this.source) throw new Error('Return holds are provided twice');
    this.source = source;
  }

  async heldIn(ctx: Ctx, lot: BlockedLot): Promise<HeldForReturns> {
    return (await this.heldInLots(ctx, [lot]))[0];
  }

  heldInLots(ctx: Ctx, lots: BlockedLot[]): Promise<HeldForReturns[]> {
    if (!this.source || !lots.length) return Promise.resolve(lots.map(() => ({ quantity: 0, numbers: [] })));
    return this.source(ctx, lots);
  }
}
