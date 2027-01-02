import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { Ctx, DbService } from '../../db/db.service';

/** The kinds of document whose progress is stored, worked out in this order (an Order's roll-up moves its Customer PO; vendor_stock and reusable_waste post what changed in the stock ledger) */
export const PROGRESS_KINDS = ['mr', 'order', 'cpo', 'vendor_stock', 'reusable_waste'] as const;
export type ProgressKind = (typeof PROGRESS_KINDS)[number];

/** A stored figure that differs from what its document's rows give now */
export interface ProgressDifference { kind: ProgressKind; id: string; label: string; field: string; stored: unknown; worked: unknown }

/** What a module gives for a kind: work out and store the progress of these documents; list where the stored differs */
export interface ProgressProvider {
  refresh(ctx: Ctx, ids: string[]): Promise<void>;
  differences(ctx: Ctx): Promise<ProgressDifference[]>;
}

/**
 * Stored progress kept up to date (report 2026-12-01 item 19; ERPNext: per_ordered / per_received / per_delivered set
 * by the documents that move them, update_prevdoc_status). Database triggers (migration 0223) queue the documents whose
 * rows changed in progress_queue and set app.progress_queued for the transaction; at its end, before it commits (DbService
 * onCommit), the queued documents are worked out again by their kind's provider and taken off. So no step that moves a
 * PO line, an issue, a dispatch or a return can forget it, and the figures commit with it or not at all. The daily
 * check (reconcile) works everything out again and corrects what differs.
 */
@Injectable()
export class ProgressQueue {
  private readonly logger = new Logger('Progress');
  private readonly providers = new Map<ProgressKind, ProgressProvider>();

  constructor(db: DbService) {
    db.onCommit((ctx) => this.atCommit(ctx));
  }

  provide(kind: ProgressKind, provider: ProgressProvider): void {
    if (this.providers.has(kind)) throw new Error(`Progress of ${kind} is provided twice`);
    this.providers.set(kind, provider);
  }

  private async atCommit(ctx: Ctx) {
    const res = await ctx.tx.execute<{ q: string | null }>(sql`select current_setting('app.progress_queued', true) as q`);
    if (res.rows[0]?.q === '1') await this.drain(ctx);
  }

  /** Everything queued (this transaction's and any left by others), worked out again, kind by kind */
  async drain(ctx: Ctx): Promise<number> {
    let done = 0;
    for (let round = 0; round < 10; round += 1) {
      await ctx.tx.execute(sql`select set_config('app.progress_queued', '', true)`);
      const rows = (await ctx.tx.execute<{ kind: ProgressKind; ref_id: string }>(sql`
        with q as (select id from progress_queue for update skip locked)
        delete from progress_queue p using q where p.id = q.id returning p.kind, p.ref_id`)).rows;
      if (!rows.length) return done;
      for (const kind of PROGRESS_KINDS) {
        const ids = [...new Set(rows.filter((r) => r.kind === kind).map((r) => r.ref_id))];
        const provider = this.providers.get(kind);
        if (ids.length && provider) await provider.refresh(ctx, ids);
        done += ids.length;
      }
    }
    this.logger.warn('Progress: still queued after 10 rounds (left for the next transaction)');
    return done;
  }

  /**
   * The daily check: what is queued is worked out, then every stored figure is compared with what its rows give now;
   * those that differ are worked out again (and returned, for the log). `fix: false` only reports
   */
  async reconcile(ctx: Ctx, { fix = true }: { fix?: boolean } = {}): Promise<ProgressDifference[]> {
    if (fix) await this.drain(ctx);
    const out: ProgressDifference[] = [];
    for (const kind of PROGRESS_KINDS) {
      const provider = this.providers.get(kind);
      if (!provider) continue;
      const found = await provider.differences(ctx);
      out.push(...found);
      if (fix && found.length) await provider.refresh(ctx, [...new Set(found.map((d) => d.id))]);
    }
    return out;
  }
}
