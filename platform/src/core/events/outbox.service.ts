import { Injectable } from '@nestjs/common';
import { Ctx } from '../../db/db.service';
import { outboxEvents } from '../../db/schema';

export interface BusinessEvent {
  /** '<docType>.<action>', e.g. 'MR.submit', 'ORDER.complete' */
  type: string;
  docType?: string;
  docId?: string;
  payload?: Record<string, unknown>;
}

/** Saves a business event in the caller's transaction: it exists only if the change it announces is committed */
@Injectable()
export class OutboxService {
  async publish(ctx: Ctx, event: BusinessEvent): Promise<string> {
    const [row] = await ctx.tx.insert(outboxEvents).values({
      tenantId: ctx.tenantId,
      type: event.type,
      docType: event.docType ?? null,
      docId: event.docId ?? null,
      payload: { ...(event.payload ?? {}), ...(ctx.userId ? { byUserId: ctx.userId } : {}) },
    }).returning({ id: outboxEvents.id });
    return row.id;
  }
}
