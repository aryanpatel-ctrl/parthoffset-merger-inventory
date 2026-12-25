import { Injectable } from '@nestjs/common';
import { Ctx } from '../../db/db.service';

/** ArtWorks taken off a Job Sheet (an edit of its rows, or an order's quantity change that dropped the last batch of one) */
export interface SheetArtworksRemoved { sheetId: string; sheetNumber: string; artworkIds: string[]; artworkNumbers: string[] }

/** A Job Sheet back to pending to be changed (reopen) */
export interface SheetReopened { sheetId: string; sheetNumber: string; reason: string | null }

/** A Job Sheet cancelled */
export interface SheetCancelled { sheetId: string; sheetNumber: string; reason: string }

/** A Job Sheet completed (the first time, or again after a reopen and a change) */
export interface SheetCompleted { sheetId: string; sheetNumber: string }

type Handler<T> = (ctx: Ctx, event: T) => Promise<void>;

/**
 * Where the documents made from a Job Sheet take part in its steps, in the same transaction, without production
 * knowing them (SAP: enhancement points). The process steps register: an ArtWork's open foils or emboss step is
 * cancelled once the ArtWork is no longer on the sheet (never a cancelled step revived or rewritten).
 */
@Injectable()
export class JobSheetHooks {
  private readonly removed: Handler<SheetArtworksRemoved>[] = [];
  private readonly reopened: Handler<SheetReopened>[] = [];
  private readonly cancelled: Handler<SheetCancelled>[] = [];
  private readonly completed: Handler<SheetCompleted>[] = [];

  onCompleted(handler: Handler<SheetCompleted>): void {
    this.completed.push(handler);
  }

  async runCompleted(ctx: Ctx, event: SheetCompleted): Promise<void> {
    for (const h of this.completed) await h(ctx, event);
  }

  onReopened(handler: Handler<SheetReopened>): void {
    this.reopened.push(handler);
  }

  async runReopened(ctx: Ctx, event: SheetReopened): Promise<void> {
    for (const h of this.reopened) await h(ctx, event);
  }

  onCancelled(handler: Handler<SheetCancelled>): void {
    this.cancelled.push(handler);
  }

  async runCancelled(ctx: Ctx, event: SheetCancelled): Promise<void> {
    for (const h of this.cancelled) await h(ctx, event);
  }

  onArtworksRemoved(handler: Handler<SheetArtworksRemoved>): void {
    this.removed.push(handler);
  }

  async runArtworksRemoved(ctx: Ctx, event: SheetArtworksRemoved): Promise<void> {
    if (!event.artworkIds.length) return;
    for (const h of this.removed) await h(ctx, event);
  }
}
