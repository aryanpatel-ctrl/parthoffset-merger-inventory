import { Body, Get, HttpCode, Param, Post } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { readOnly } from '../../common/read-only';
import { COUNTRIES, STATES_OF } from '../../core/geo/countries';
import { can, Principal } from '../../core/authz/authz';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RightInService, SignedIn } from '../../modules/auth/auth.guard';
import { DepartmentsService, DesignationsService } from '../../modules/users/people-masters.service';
import { RolesService } from '../../modules/users/roles.service';
import { UsersService } from '../../modules/users/users.service';
import { CompatController, CompatError } from '../compat-http';
import { legacyId } from '../compat-ids';
import { collectPages, OldPage } from '../compat-shapes';

/** What the duplicate check reads for each of the users admin's collections (the current screens' blur checks) */
const CHECKS: Record<string, { right: string; fields: Record<string, string> }> = {
  users: { right: 'user_read', fields: { name: 'name', userName: 'userName', email: 'email', number: 'phone' } },
  roles: { right: 'role_read', fields: { roleName: 'name' } },
  departments: { right: 'department_read', fields: { name: 'name' } },
  designations: { right: 'designation_read', fields: { name: 'name' } },
};
const COLLECTION = new Map<string, keyof typeof CHECKS>([
  ['users', 'users'], ['user', 'users'], ['role', 'roles'], ['roles', 'roles'], ['department', 'departments'], ['departments', 'departments'], ['designation', 'designations'], ['designations', 'designations'],
]);
const CHECKED = "the collection's own read right (users: user_read, roles: role_read, departments: department_read, designations: designation_read): without it, or for another collection, nothing is looked up";

type Body = { collection?: unknown; field?: unknown; value?: unknown; objectId?: unknown };

/**
 * The current app's small shared routes the forms call:
 *   POST /custom-api/existingField  the forms' duplicate check on blur ({ collection, field, value, objectId }): for the
 *                                   users admin's collections (users, roles, departments, designations), with their read
 *                                   right, the platform's list finds the same value (any case, active or not, not the
 *                                   record itself), answered as the current app: 200 { status: false, "<field> already
 *                                   exists in <collection>" } or { status: true }. Other collections, or without the
 *                                   right, are not looked up ({ status: true }): the platform refuses a duplicate when
 *                                   the record is saved (its own rule, 409)
 *   GET  /location/pincode/:pincode the address forms' pincode lookup: asks the public India Post service
 *                                   (api.postalpincode.in, only the 6-digit pincode is sent, 3 s limit, kept 24 h) and answers
 *                                   state, district and the post-office areas as cities; unknown pincode: "not_found"; service
 *                                   down: "error" (the form then asks for the state and city by hand)
 *   GET  /location/countries, /location/states/:country, /location/cities/:country/:state  the address forms' lists
 *                                   (robustness check 2026-11-03: they called a website from the browser, which failed):
 *                                   countries and India's states as system data (core/geo), a state's cities those the
 *                                   tenant's clients and suppliers already have there (the city is typed when new)
 */
@CompatController()
export class CompatOtherController {
  constructor(
    private readonly db: DbService,
    private readonly users: UsersService,
    private readonly roles: RolesService,
    private readonly departments: DepartmentsService,
    private readonly designations: DesignationsService,
  ) {}

  private read<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, async (ctx) => work(await readOnly(ctx)));
  }

  @Post('custom-api/existingField')
  @RightInService(CHECKED)
  @HttpCode(200)
  async existingField(@Auth() who: Principal, @Body() body: Body) {
    const { collection, field, value, objectId } = body || {};
    const missing = [!collection && 'collection', !field && 'field', (value === undefined || value === null || value === '') && 'value'].filter(Boolean);
    if (missing.length) throw new CompatError(400, `Missing required parameters: ${missing.join(', ')}`);
    if (typeof collection !== 'string' || typeof field !== 'string' || !/^[A-Za-z0-9_.]+$/.test(field) || typeof value === 'object') throw new CompatError(400, 'Invalid parameters');
    const free = { status: true, message: `${field} is available` };
    const key = COLLECTION.get(collection.toLowerCase());
    const check = key ? CHECKS[key] : null;
    const platformField = check?.fields[field];
    if (!key || !check || !platformField || !can(who, check.right)) return free;
    const wanted = String(value).trim().toLowerCase();
    const self = typeof objectId === 'string' ? objectId.toLowerCase() : null;
    const rows = await this.read(who, (ctx) => collectPages<Record<string, unknown>>({ page: 1, limit: 1000 }, (p, l) => {
      const query = { q: String(value).trim(), status: 'all', page: String(p), limit: String(l) };
      const list = key === 'users' ? this.users.list(ctx, query) : key === 'roles' ? this.roles.list(ctx, query) : (key === 'departments' ? this.departments : this.designations).list(ctx, query);
      return list as Promise<OldPage<Record<string, unknown>>>;
    }));
    const taken = rows.data.some((r) => String(r[platformField] ?? '').trim().toLowerCase() === wanted
      && (!self || (legacyId(r.id) as string) !== self && r.id !== self));
    return taken ? { status: false, message: `${field} already exists in ${collection}` } : free;
  }

  @Get('location/countries')
  @SignedIn()
  countries() {
    return { status: true, data: COUNTRIES() };
  }

  @Get('location/states/:country')
  @SignedIn()
  states(@Param('country') country: string) {
    return { status: true, data: STATES_OF(String(country ?? '')) };
  }

  /** The cities of a state the tenant's clients (their addresses) and suppliers have, by name, each once */
  @Get('location/cities/:country/:state')
  @SignedIn()
  async cities(@Auth() who: Principal, @Param('country') country: string, @Param('state') state: string) {
    const name = STATES_OF(String(country ?? '')).find((x) => x.iso2 === String(state ?? '').toUpperCase())?.name;
    if (!name) return { status: true, data: [] };
    const rows = await this.read(who, async (ctx) => (await ctx.tx.execute<{ city: string }>(sql`
      select min(city) as city from (
        select trim(a.city) as city from addresses a where lower(trim(a.state)) = lower(${name}) and coalesce(trim(a.city), '') <> ''
        union all select trim(city) from suppliers where lower(trim(state)) = lower(${name}) and coalesce(trim(city), '') <> ''
      ) c group by lower(city) order by lower(city)`)).rows);
    return { status: true, data: rows.map((r) => ({ id: r.city, name: r.city })) };
  }

  @Get('location/pincode/:pincode')
  @SignedIn()
  async pincode(@Param('pincode') pincode: string) {
    const pin = String(pincode ?? '').trim();
    if (!/^[1-9]\d{5}$/.test(pin)) {
      return { status: true, data: { found: false, reason: 'not_found', pincode: pin, message: 'Not a valid 6-digit pincode' } };
    }
    const hit = PIN_CACHE.get(pin);
    if (hit && hit.until > Date.now()) return { status: true, data: hit.data };
    try {
      const res = await fetch(`https://api.postalpincode.in/pincode/${pin}`, { signal: AbortSignal.timeout(3000) });
      const body: any = await res.json();
      const offices: any[] = body?.[0]?.Status === 'Success' ? body[0].PostOffice ?? [] : [];
      if (offices.length === 0) {
        // The service answered: this pincode does not exist. Cached, so a wrong pincode is not asked again.
        const data = { found: false, reason: 'not_found', pincode: pin, message: 'Pincode not found' };
        PIN_CACHE.set(pin, { until: Date.now() + PIN_TTL_MS, data });
        return { status: true, data };
      }
      const names = [...new Set(offices.map((o) => String(o.Name ?? '').trim()).filter(Boolean))];
      const data = {
        found: true,
        pincode: pin,
        state: String(offices[0].State ?? '').trim(),
        district: String(offices[0].District ?? '').trim(),
        cities: names.map((n) => ({ id: n, name: n })),
        source: 'postalpincode',
      };
      PIN_CACHE.set(pin, { until: Date.now() + PIN_TTL_MS, data });
      return { status: true, data };
    } catch {
      // Service down or slow: the form falls back to choosing the state and typing the city.
      return { status: true, data: { found: false, reason: 'error', pincode: pin, message: 'Pincode service unreachable' } };
    }
  }
}

const PIN_TTL_MS = 24 * 60 * 60 * 1000;
const PIN_CACHE = new Map<string, { until: number; data: Record<string, unknown> }>();
