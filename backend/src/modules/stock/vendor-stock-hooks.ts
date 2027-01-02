import { Injectable } from '@nestjs/common';
import { Ctx } from '../../db/db.service';
import type { StepKind } from '../process-steps/domain/process-step-rules';

/** The document that puts goods in a tooling vendor's count, or takes them back */
export interface VendorStockDoc { id: string; number: string }
export interface VendorStockSource {
  /** A vendor our stock is sent to: an active tooling supplier (the one already on the document stays, whatever it is now) */
  vendor(ctx: Ctx, id: unknown, current?: string | null): Promise<{ id: string; name: string }>;
  /** The document's goods put in the vendor's count of that kind, whole pieces only; `value`: what they were worth in our stock */
  add(ctx: Ctx, doc: VendorStockDoc, to: { supplierId: string; kind: StepKind }, quantity: number, note: string, value: number): Promise<void>;
  /** All the document put there taken back: refused once the vendor used them */
  takeBack(ctx: Ctx, doc: VendorStockDoc, why: string): Promise<void>;
}

/**
 * Where stock, purchasing and receiving put our blanks in the count kept at a tooling vendor (owner 2026-12-26: a stock
 * transfer sent to the vendor, a PO delivered there) without knowing Process Approval, which keeps the count
 * (ARCHITECTURE.md: a lower module asks through a hook). ProcessStepsModule provides it
 */
@Injectable()
export class VendorStockHooks implements VendorStockSource {
  private source: VendorStockSource | null = null;

  provide(source: VendorStockSource): void {
    if (this.source) throw new Error('The vendor stock is provided twice');
    this.source = source;
  }

  private get given(): VendorStockSource {
    if (!this.source) throw new Error('No vendor stock is provided');
    return this.source;
  }

  vendor(ctx: Ctx, id: unknown, current?: string | null) { return this.given.vendor(ctx, id, current); }
  add(ctx: Ctx, doc: VendorStockDoc, to: { supplierId: string; kind: StepKind }, quantity: number, note: string, value: number) { return this.given.add(ctx, doc, to, quantity, note, value); }
  takeBack(ctx: Ctx, doc: VendorStockDoc, why: string) { return this.given.takeBack(ctx, doc, why); }
}
