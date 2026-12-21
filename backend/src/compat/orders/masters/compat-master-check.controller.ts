import { Body, Get, HttpCode, Param, Post } from '@nestjs/common';
import { assertCan, Principal } from '../../../core/authz/authz';
import { DomainError } from '../../../core/domain-error';
import { DbService } from '../../../db/db.service';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { MasterCheckService, RETIRE_RIGHT } from '../../../modules/masters/master-check.service';
import { CompatController, oldOk } from '../../compat-http';
import { legacyId } from '../../compat-ids';
import { mongoIds } from '../../compat-shapes';
import { readAs, runAs } from '../orders-shared';

/**
 * Master Data Check (owner 2026-12-12): the gaps in the masters the job calculations read, each row opening its form.
 *   GET  /master-data-check                  the gaps (each row in use or never used)
 *   POST /master-data-check/:key/retire      { ids } the never-used records of that gap made inactive (owner 2026-12-13);
 *                                            the record's own update right (paper item_update, product product_update,
 *                                            coating coating_update, film lamination_update)
 */
@CompatController('master-data-check')
export class CompatMasterCheckController {
  constructor(private readonly db: DbService, private readonly checks: MasterCheckService) {}

  @Get()
  @RequirePermission(['item_read', 'machine_read'])
  async list(@Auth() who: Principal) {
    return oldOk('Master data checked', mongoIds(await readAs(this.db, who, (ctx) => this.checks.check(ctx))));
  }

  @Post(':key/retire')
  @HttpCode(200)
  @RequirePermission(['item_update', 'product_update', 'coating_update', 'lamination_update'])
  async retire(@Auth() who: Principal, @Param('key') key: string, @Body() body: { ids?: unknown }) {
    const right = RETIRE_RIGHT[key];
    if (!right) throw new DomainError('These records are fixed on their own form, not made inactive from here', 422);
    assertCan(who, right, undefined, 'make these records inactive');
    const done = await runAs(this.db, who, async (ctx) => {
      // The screen's ids are the rows' as it was shown them: matched to the gap's own records
      const rows = (await this.checks.check(ctx)).find((g) => g.key === key)?.rows ?? [];
      const byShown = new Map(rows.map((r) => [legacyId(r.id) as string, r.id]));
      const given = Array.isArray(body?.ids) ? body.ids.map(String) : [];
      const ids = given.map((g) => byShown.get(g.toLowerCase()) ?? (rows.some((r) => r.id === g) ? g : null)).filter((x): x is string => !!x);
      const out = await this.checks.retireUnused(ctx, key, ids.length ? ids : given);
      return { ...out, left: out.left + (given.length - (ids.length || given.length)) };
    });
    const words = `${done.retired} made inactive${done.left ? `; ${done.left} left as ${done.left === 1 ? 'it is (in use, or fixed meanwhile)' : 'they are (in use, or fixed meanwhile)'}` : ''}`;
    return oldOk(words, done);
  }
}
