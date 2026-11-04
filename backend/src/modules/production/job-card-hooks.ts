import { Injectable } from '@nestjs/common';
import type { Ctx } from '../../db/db.service';

export interface JobCardCancelled { cardId: string; reason: string }
/** Its sheets changed while released: more (an order increase) or fewer (that increase undone) */
export interface JobCardResized { cardId: string; extraSheets: number; extraPaper: number }
type Handler<T> = (ctx: Ctx, event: T) => Promise<void>;

/** What the modules above production do when a Job Card changes under them (manufacturing's job steps); production knows none of them */
@Injectable()
export class JobCardHooks {
  private readonly cancelledHandlers: Handler<JobCardCancelled>[] = [];
  private readonly resizedHandlers: Handler<JobCardResized>[] = [];

  onCancelled(handler: Handler<JobCardCancelled>): void { this.cancelledHandlers.push(handler); }
  onResized(handler: Handler<JobCardResized>): void { this.resizedHandlers.push(handler); }

  async cancelled(ctx: Ctx, event: JobCardCancelled) { for (const h of this.cancelledHandlers) await h(ctx, event); }
  async resized(ctx: Ctx, event: JobCardResized) { for (const h of this.resizedHandlers) await h(ctx, event); }
}
