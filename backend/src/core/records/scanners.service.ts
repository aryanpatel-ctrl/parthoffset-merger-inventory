import { createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { desc, eq } from 'drizzle-orm';
import { DomainError } from '../domain-error';
import { Ctx, DbService } from '../../db/db.service';
import { scanners, users } from '../../db/schema';
import { SettingsService } from '../settings/settings.service';

/** Setting: only a registered scanner may scan (off: any computer may, and a registered one is named in the records) */
export const REGISTERED_ONLY = 'scan.registered_only';
const hashOf = (key: string) => createHash('sha256').update(key).digest('hex');

/**
 * The scanners and computers the factory scans with (owner 2027-01-01): each registered once from itself, by a name. It
 * keeps a key made here, sent with every scan; only the key's hash is stored. One turned off is refused from then on
 */
@Injectable()
export class ScannersService {
  constructor(private readonly db: DbService, private readonly settings: SettingsService) {}

  async list(ctx: Ctx, key?: unknown) {
    const mine = typeof key === 'string' && key ? hashOf(key) : null;
    const rows = await ctx.tx.select({ id: scanners.id, name: scanners.name, status: scanners.status, keyHash: scanners.keyHash, lastUsedAt: scanners.lastUsedAt, at: scanners.createdAt, by: users.name })
      .from(scanners).leftJoin(users, eq(users.id, scanners.createdBy)).orderBy(desc(scanners.status), scanners.name);
    return { scanners: rows.map(({ keyHash, ...r }) => ({ ...r, thisOne: keyHash === mine })), registeredOnly: !!(await this.settings.get<boolean>(ctx, REGISTERED_ONLY)).value };
  }

  /** This device registered: its key, said once */
  async register(ctx: Ctx, name: unknown) {
    const said = typeof name === 'string' ? name.trim() : '';
    if (!said || said.length > 60) throw new DomainError('Give the scanner a name (up to 60 letters)', 422);
    const key = randomBytes(24).toString('base64url');
    const [made] = await ctx.tx.insert(scanners).values({ tenantId: ctx.tenantId, name: said, keyHash: hashOf(key), createdBy: ctx.userId }).onConflictDoNothing().returning({ id: scanners.id });
    if (!made) throw new DomainError(`A scanner is called ${said} already`, 409);
    return { id: made.id, name: said, key };
  }

  async turn(ctx: Ctx, id: string, on: boolean) {
    const [r] = await ctx.tx.update(scanners).set({ status: on ? 1 : 0 }).where(eq(scanners.id, id)).returning({ name: scanners.name });
    if (!r) throw new DomainError('That scanner is not found', 404);
    return r;
  }

  /** The device a scan came from, its use kept; refused when it is turned off, or when only registered ones may scan */
  async check(who: { tenantId: string; userId: string }, key: unknown) {
    return this.db.inContext(who, async (ctx) => {
      const [s] = typeof key === 'string' && key ? await ctx.tx.select({ id: scanners.id, name: scanners.name, status: scanners.status }).from(scanners).where(eq(scanners.keyHash, hashOf(key))) : [];
      if (s && !s.status) throw new DomainError(`${s.name} is turned off: it may not scan`, 403);
      if (s) await ctx.tx.update(scanners).set({ lastUsedAt: new Date() }).where(eq(scanners.id, s.id));
      else if ((await this.settings.get<boolean>(ctx, REGISTERED_ONLY)).value) throw new DomainError('This scanner is not registered: Stock Transfer, Scan records, Scanners', 403);
      return s ?? null;
    });
  }
}
