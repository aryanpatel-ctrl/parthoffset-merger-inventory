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
  private source: ((ctx: Ctx, lot: BlockedLot) => Promise<HeldForReturns>) | null = null;

  provide(source: (ctx: Ctx, lot: BlockedLot) => Promise<HeldForReturns>): void {
    if (this.source) throw new Error('Return holds are provided twice');
    this.source = source;
  }

  heldIn(ctx: Ctx, lot: BlockedLot): Promise<HeldForReturns> {
    return this.source ? this.source(ctx, lot) : Promise.resolve({ quantity: 0, numbers: [] });
  }
}
