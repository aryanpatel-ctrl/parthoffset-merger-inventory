import { createHash } from 'node:crypto';
import { CallHandler, ConflictException, ExecutionContext, Injectable, NestInterceptor, OnModuleInit, StreamableFile } from '@nestjs/common';
import { and, eq, lt, sql } from 'drizzle-orm';
import type { Request, Response } from 'express';
import { from, lastValueFrom, Observable } from 'rxjs';
import { DbService } from '../../db/db.service';
import { requestKeys } from '../../db/schema';
import { requestContext } from './request-context';

const WRITES = ['POST', 'PUT', 'PATCH', 'DELETE'];
/** Answers with secrets in them (tokens, passwords) are never kept */
const PRIVATE = /\/(auth|users?|public)(\/|$|\?)/i;
const KEEP_DAYS = 2;
const MAX_ANSWER = 512 * 1024;
const isDuplicate = (e: unknown) => {
  const c = (e as { cause?: { code?: string; constraint?: string } })?.cause ?? (e as { code?: string; constraint?: string });
  return c?.code === '23505' && c?.constraint === 'request_keys_of';
};

/**
 * One save is done once (owner 2027-01-01). The screens send a key with each save (Idempotency-Key) and the same key
 * when they send the same save again because no answer came. The key is written in the save's own transaction: both are
 * kept or neither is. Sent again, the first answer is given and nothing is done. Two at the same moment: one waits for
 * the other. A save that was refused leaves no key, so it may be corrected and sent again
 */
@Injectable()
export class RequestKeys implements NestInterceptor, OnModuleInit {
  constructor(private readonly db: DbService) {}

  onModuleInit(): void {
    this.db.onCommit(async (ctx) => {
      const scope = requestContext.getStore();
      if (!scope?.saveKey || scope.saveKey.kept) return;
      // Only a transaction that wrote something
      const [{ wrote }] = (await ctx.tx.execute<{ wrote: boolean }>(sql`select pg_current_xact_id_if_assigned() is not null as wrote`)).rows;
      if (!wrote) return;
      await ctx.tx.insert(requestKeys).values({ tenantId: ctx.tenantId, key: scope.saveKey.key, hash: scope.saveKey.hash });
      scope.saveKey.kept = true;
    });
  }

  private async answerOf(tenantId: string, key: string, hash: string) {
    const [row] = await this.db.forTenant(tenantId, (tx) => tx.select().from(requestKeys).where(eq(requestKeys.key, key)).limit(1));
    if (!row) return null;
    if (row.hash !== hash) throw new ConflictException('This save was sent before with other figures. Reload the page.');
    if (row.statusCode === null) throw new ConflictException('This is saved already. Reload the page.');
    return row;
  }

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<Request & { auth?: { tenantId: string; userId: string } }>();
    const given = req.headers['idempotency-key'];
    const key = typeof given === 'string' ? given.trim() : '';
    const scope = requestContext.getStore();
    if (!scope || !req.auth || !WRITES.includes(req.method) || key.length < 8 || key.length > 60 || PRIVATE.test(req.originalUrl)) return next.handle();
    const { tenantId, userId } = req.auth;
    // A person's own: nobody is given another's answer
    const own = `${userId}:${key}`;
    const hash = createHash('sha256').update(`${req.method} ${req.originalUrl} ${JSON.stringify(req.body ?? null)}`).digest('hex');
    const res = context.switchToHttp().getResponse<Response>();
    const again = async () => {
      const had = await this.answerOf(tenantId, own, hash);
      if (!had) return null;
      res.status(had.statusCode as number);
      return { answer: had.answer };
    };
    const before = await again();
    if (before) return from([before.answer]);
    scope.saveKey = { key: own, hash, kept: false };
    try {
      const answer = await lastValueFrom(next.handle(), { defaultValue: undefined });
      if (scope.saveKey.kept) {
        const text = answer === undefined || res.headersSent || answer instanceof StreamableFile || Buffer.isBuffer(answer) ? null : JSON.stringify(answer);
        const kept = text !== null && text.length <= MAX_ANSWER;
        scope.saveKey.done = true;
        await this.db.forTenant(tenantId, async (tx) => {
          if (kept) await tx.update(requestKeys).set({ statusCode: res.statusCode, answer: JSON.parse(text) }).where(eq(requestKeys.key, own));
          await tx.delete(requestKeys).where(lt(requestKeys.createdAt, new Date(Date.now() - KEEP_DAYS * 86400_000)));
        });
      }
      return from([answer]);
    } catch (e) {
      // The same save at the same moment was first: its answer, once it is there
      if (isDuplicate(e)) {
        for (let i = 0; i < 20; i += 1) {
          try {
            const first = await again();
            if (first) return from([first.answer]);
            break;
          } catch (still) {
            if (i === 19 || !(still instanceof ConflictException)) throw still;
            await new Promise((r) => setTimeout(r, 150));
          }
        }
        throw new ConflictException('This is saved already. Reload the page.');
      }
      // Refused after a part was written: no key stays, it may be corrected and sent again
      if (scope.saveKey.kept && !scope.saveKey.done) await this.db.forTenant(tenantId, (tx) => tx.delete(requestKeys).where(and(eq(requestKeys.key, own))));
      throw e;
    }
  }
}
