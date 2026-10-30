import { Injectable } from '@nestjs/common';
import { and, eq, gt, lte, sql } from 'drizzle-orm';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx, DbService } from '../../db/db.service';
import { authAttempts } from '../../db/schema';
import { AttemptKind, LOCKOUT_SETTINGS, lockoutMessage } from './domain/lockout';

/**
 * Counts attempts for the lock-out in the database (every server sees the same counts, and a restart forgets none).
 * Attempts are recorded in their own transaction, so a refused login that rolls back still counts.
 */
@Injectable()
export class LockoutService {
  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
  ) {}

  private async limits(ctx: Ctx, kind: AttemptKind) {
    const keys = LOCKOUT_SETTINGS[kind];
    const [max, minutes] = await Promise.all([this.settings.get<number>(ctx, keys.max), this.settings.get<number>(ctx, keys.minutes)]);
    return { max: max.value, minutes: minutes.value, since: sql`now() - make_interval(mins => ${minutes.value})` };
  }

  /** Refused (429) once the window holds as many attempts as the limit */
  async assertAllowed(tenantId: string, kind: AttemptKind, key: string): Promise<void> {
    await this.db.inContext({ tenantId }, async (ctx) => {
      const { max, minutes, since } = await this.limits(ctx, kind);
      const [{ n }] = await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(authAttempts)
        .where(and(eq(authAttempts.kind, kind), eq(authAttempts.key, key), gt(authAttempts.at, since)));
      if (n >= max) throw new DomainError(lockoutMessage(kind, minutes), 429);
    });
  }

  /** One attempt counted (a failed login or password check, or a password-link request); older ones are let go */
  async record(tenantId: string, kind: AttemptKind, key: string): Promise<void> {
    await this.db.inContext({ tenantId }, async (ctx) => {
      const { since } = await this.limits(ctx, kind);
      await ctx.tx.delete(authAttempts).where(and(eq(authAttempts.kind, kind), eq(authAttempts.key, key), lte(authAttempts.at, since)));
      await ctx.tx.insert(authAttempts).values({ tenantId, kind, key });
    });
  }

  /** Every request counts (password links): refused at the limit, else counted */
  async hit(tenantId: string, kind: AttemptKind, key: string): Promise<void> {
    await this.assertAllowed(tenantId, kind, key);
    await this.record(tenantId, kind, key);
  }
}
