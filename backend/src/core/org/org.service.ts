import { Injectable } from '@nestjs/common';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { masterName, optionalText, statusOf } from '../../common/fields';
import { Ctx } from '../../db/db.service';
import { companies, holidayLists, plants, stockBalances, stockMovements, storageLocations } from '../../db/schema';
import { AuditService } from '../audit/audit.service';
import { diff } from '../audit/diff';
import { Principal } from '../authz/authz';
import { assertHoldsAt, Scope } from '../authz/grants';
import { DomainError } from '../domain-error';
import { LOCATION_KIND_LIST, LOCATION_KINDS, LocationKind } from './location-kinds';
import { descendantsOf, locationPaths, warehouseName } from './location-tree';
import { normaliseGstin, stateCodeOf } from '../tax/gstin';

const CODE = /^[A-Z0-9][A-Z0-9_-]{0,19}$/;
/** The places the platform makes itself, one of a kind: never a group (a check in the database too) */
const GROUPLESS: readonly LocationKind[] = ['wip', 'vendor'];
const kindWord = (kind: string) => (LOCATION_KINDS[kind as LocationKind] ?? kind).toLowerCase();

const checkCode = (code: string, what: string) => {
  if (!CODE.test(code)) throw new DomainError(`${what} code: capital letters, digits, - or _, up to 20 characters ("${code}")`, 422);
};
/** A duplicate code (unique index) as a clear refusal */
const uniqueOr = async <T>(work: Promise<T>, message: string): Promise<T> => {
  try {
    return await work;
  } catch (e) {
    const code = (e as { cause?: { code?: string }; code?: string }).cause?.code || (e as { code?: string }).code;
    if (code === '23505') throw new DomainError(message, 409);
    throw e;
  }
};

/**
 * Organisation levels: companies (legal entities) → plants → storage locations. Created with their change document;
 * the GSTIN's first two digits give the company's state.
 */
@Injectable()
export class OrgService {
  constructor(private readonly audit: AuditService) {}

  /**
   * Refused unless `who` holds org_manage where the change reaches: a new company needs it for the whole tenant; a
   * company, a plant (and a new plant of a company) or a storage location (its plant) needs it there
   */
  async assertManage(ctx: Ctx, who: Pick<Principal, 'grants'>, at: { companyId?: string; plantId?: string; storageLocationId?: string } = {}) {
    let scope: Scope = { companyId: at.companyId ?? null, plantId: null };
    const plantId = at.storageLocationId
      ? (await this.one(ctx.tx.select({ id: storageLocations.id, plantId: storageLocations.plantId }).from(storageLocations).where(eq(storageLocations.id, at.storageLocationId)).limit(1), 'Storage location')).plantId
      : at.plantId;
    if (plantId) {
      const plant = await this.one(ctx.tx.select({ id: plants.id, companyId: plants.companyId }).from(plants).where(eq(plants.id, plantId)).limit(1), 'Plant');
      scope = { companyId: plant.companyId, plantId: plant.id };
    }
    assertHoldsAt(who, 'org_manage', scope, 'change the organisation');
  }

  async createCompany(ctx: Ctx, input: { code: string; name: string; legalName?: string; gstin?: string; timeZone?: string; fyStartMonth?: number }) {
    checkCode(input.code, 'Company');
    const name = masterName(input.name, 'The company', 200);
    const typedGstin = optionalText(input.gstin, 'The GSTIN', 30);
    const gstin = typedGstin ? normaliseGstin(typedGstin) : null;
    if (input.fyStartMonth !== undefined && !(Number.isInteger(input.fyStartMonth) && input.fyStartMonth >= 1 && input.fyStartMonth <= 12)) {
      throw new DomainError('The financial year start month is 1 to 12', 422);
    }
    if (input.timeZone) {
      try { new Intl.DateTimeFormat('en', { timeZone: input.timeZone }); } catch { throw new DomainError(`Unknown time zone ${input.timeZone}`, 422); }
    }
    const [row] = await uniqueOr(ctx.tx.insert(companies).values({
      tenantId: ctx.tenantId, code: input.code, name, legalName: optionalText(input.legalName, 'The legal name', 200), gstin,
      stateCode: gstin ? stateCodeOf(gstin) : null, ...(input.timeZone ? { timeZone: input.timeZone } : {}),
      ...(input.fyStartMonth ? { fyStartMonth: input.fyStartMonth } : {}),
    }).returning(), `A company with code ${input.code} already exists`);
    await this.audit.record(ctx, { docType: 'COMPANY', docId: row.id, action: 'create', changes: [{ field: 'code', from: null, to: row.code }, { field: 'name', from: null, to: row.name }] });
    return row;
  }

  async createPlant(ctx: Ctx, input: { companyId: string; code: string; name: string; address?: string }) {
    checkCode(input.code, 'Plant');
    const [company] = await ctx.tx.select({ id: companies.id }).from(companies).where(eq(companies.id, input.companyId)).limit(1);
    if (!company) throw new DomainError('Company not found', 404);
    const [row] = await uniqueOr(ctx.tx.insert(plants).values({ tenantId: ctx.tenantId, companyId: input.companyId, code: input.code, name: masterName(input.name, 'The plant'), address: optionalText(input.address, 'The address') }).returning(),
      `A plant with code ${input.code} already exists`);
    await this.audit.record(ctx, { docType: 'PLANT', docId: row.id, action: 'create', changes: [{ field: 'code', from: null, to: row.code }, { field: 'companyId', from: null, to: row.companyId }] });
    return row;
  }

  /**
   * A storage location of a plant (kinds: core/org/location-kinds). A job worker's place (vendor) names its supplier
   * (the masters check it is a job worker); one work in process per plant, one place per job worker and plant
   */
  async createStorageLocation(ctx: Ctx, input: { plantId: string; code: string; name: string; kind?: string; supplierId?: string | null; parentId?: string | null; isGroup?: boolean }) {
    checkCode(input.code, 'Storage location');
    // A rack or bin: under a group of the plant, of the group's kind (racks and bins: ERPNext's Warehouse tree)
    const parent = input.parentId ? await this.parentOf(ctx, input.parentId, { plantId: input.plantId, active: true }) : null;
    const kind = input.kind || parent?.kind || 'store';
    if (parent && parent.kind !== kind) throw new DomainError(`The child warehouses of ${parent.name} are of Warehouse Type ${kindWord(parent.kind)}, not ${kindWord(kind)}`, 422);
    const isGroup = input.isGroup === true;
    if (isGroup && GROUPLESS.includes(kind as LocationKind)) throw new DomainError(`A ${kindWord(kind)} warehouse is made by the platform and is never a group`, 422);
    if (!(LOCATION_KIND_LIST as string[]).includes(kind)) throw new DomainError(`Storage location kind is one of: ${LOCATION_KIND_LIST.join(', ')}`, 422);
    if ((kind === 'vendor') !== !!input.supplierId) throw new DomainError(kind === 'vendor' ? 'A job worker\'s place names its supplier' : 'Only a job worker\'s place (vendor) names a supplier', 422);
    const [plant] = await ctx.tx.select({ id: plants.id }).from(plants).where(eq(plants.id, input.plantId)).limit(1);
    if (!plant) throw new DomainError('Plant not found', 404);
    if (kind === 'wip' || kind === 'vendor') {
      const [other] = await ctx.tx.select({ code: storageLocations.code }).from(storageLocations).where(and(
        eq(storageLocations.plantId, plant.id), eq(storageLocations.kind, kind), eq(storageLocations.status, 1),
        kind === 'vendor' ? eq(storageLocations.supplierId, input.supplierId as string) : undefined,
      )).limit(1);
      if (other) throw new DomainError(`This plant already has its ${kind === 'wip' ? 'work in process' : 'place for that job worker'} (${other.code})`, 409);
    }
    const [row] = await uniqueOr(ctx.tx.insert(storageLocations).values({
      tenantId: ctx.tenantId, plantId: input.plantId, code: input.code, name: masterName(input.name, 'The storage location'), kind, supplierId: input.supplierId ?? null, parentId: parent?.id ?? null, isGroup,
    }).returning(), `This plant already has a storage location ${input.code}`);
    await this.audit.record(ctx, { docType: 'STORAGE_LOCATION', docId: row.id, action: 'create', changes: [
      { field: 'code', from: null, to: row.code }, { field: 'plantId', from: null, to: row.plantId },
      ...(parent ? [{ field: 'parent', from: null, to: parent.name }] : []), ...(isGroup ? [{ field: 'isGroup', from: null, to: true }] : []),
    ] });
    return row;
  }

  private async one<T extends { id: string }>(rows: Promise<T[]>, what: string): Promise<T> {
    const [row] = await rows;
    if (!row) throw new DomainError(`${what} not found`, 404);
    return row;
  }

  /** What a company is called and where it is registered. Its code stays: documents and reports name it */
  /**
   * A Default Holiday List (ERPNext: Company › Default Holiday List; 0234): an active list, or the one it has (`keep`);
   * undefined: not given (kept); null: none
   */
  private async holidayListOf(ctx: Ctx, given: string | null | undefined, keep: string | null): Promise<string | null> {
    if (given === undefined) return keep;
    if (!given) return null;
    const [l] = await ctx.tx.select({ id: holidayLists.id, name: holidayLists.holidayListName, status: holidayLists.status }).from(holidayLists).where(eq(holidayLists.id, given)).limit(1);
    if (!l) throw new DomainError('Holiday List not found in Master › Holiday List', 404);
    if (l.status !== 1 && l.id !== keep) throw new DomainError(`Holiday List ${l.name} is inactive: choose an active one`, 422);
    return l.id;
  }

  async updateCompany(ctx: Ctx, id: string, input: { name?: string; legalName?: string | null; gstin?: string | null; timeZone?: string; defaultHolidayListId?: string | null }) {
    const before = await this.one(ctx.tx.select().from(companies).where(eq(companies.id, id)).limit(1), 'Company');
    const name = input.name === undefined ? before.name : masterName(input.name, 'The company', 200);
    const typedGstin = input.gstin === undefined ? undefined : optionalText(input.gstin, 'The GSTIN', 30);
    const gstin = typedGstin === undefined ? before.gstin : (typedGstin ? normaliseGstin(typedGstin) : null);
    const timeZone = input.timeZone || before.timeZone;
    try { new Intl.DateTimeFormat('en', { timeZone }); } catch { throw new DomainError(`Unknown time zone ${timeZone}`, 422); }
    const after = {
      name, legalName: input.legalName === undefined ? before.legalName : optionalText(input.legalName, 'The legal name', 200), gstin, stateCode: gstin ? stateCodeOf(gstin) : null, timeZone,
      defaultHolidayListId: await this.holidayListOf(ctx, input.defaultHolidayListId, before.defaultHolidayListId),
    };
    const changes = diff({ name: before.name, legalName: before.legalName, gstin: before.gstin, stateCode: before.stateCode, timeZone: before.timeZone, defaultHolidayListId: before.defaultHolidayListId }, after);
    if (changes.length) {
      await ctx.tx.update(companies).set(after).where(eq(companies.id, id));
      await this.audit.record(ctx, { docType: 'COMPANY', docId: id, action: 'update', changes });
    }
    return { ...before, ...after };
  }

  /** A plant's name and address. Its code stays */
  async updatePlant(ctx: Ctx, id: string, input: { name?: string; address?: string | null; defaultHolidayListId?: string | null }) {
    const before = await this.one(ctx.tx.select().from(plants).where(eq(plants.id, id)).limit(1), 'Plant');
    const name = input.name === undefined ? before.name : masterName(input.name, 'The plant');
    const after = {
      name, address: input.address === undefined ? before.address : optionalText(input.address, 'The address'),
      // Its Default Holiday List (0234): none, its company's
      defaultHolidayListId: await this.holidayListOf(ctx, input.defaultHolidayListId, before.defaultHolidayListId),
    };
    const changes = diff({ name: before.name, address: before.address, defaultHolidayListId: before.defaultHolidayListId }, after);
    if (changes.length) {
      await ctx.tx.update(plants).set(after).where(eq(plants.id, id));
      await this.audit.record(ctx, { docType: 'PLANT', docId: id, action: 'update', changes });
    }
    return { ...before, ...after };
  }

  /**
   * A storage location's name, the group it sits under (moved: null to the top level) and whether it is a group. Its
   * code and kind stay: stock and postings depend on them. A location goes under an active group of its plant and kind,
   * never under itself or one of its own racks and bins; one with stock movements stays a place stock is kept in (add a
   * group and move it under that); a group with racks or bins under it stays a group
   */
  async updateStorageLocation(ctx: Ctx, id: string, input: { name?: string; parentId?: string | null; isGroup?: boolean }) {
    const before = await this.one(ctx.tx.select().from(storageLocations).where(eq(storageLocations.id, id)).limit(1), 'Storage location');
    const name = input.name === undefined ? before.name : masterName(input.name, 'The storage location');
    const parentId = input.parentId === undefined ? before.parentId : input.parentId || null;
    const isGroup = input.isGroup === undefined ? before.isGroup : input.isGroup === true;
    const changes: { field: string; from: unknown; to: unknown }[] = [];
    if (name !== before.name) changes.push({ field: 'name', from: before.name, to: name });
    if (parentId !== before.parentId) {
      const parent = parentId ? await this.parentOf(ctx, parentId, { plantId: before.plantId, active: before.status === 1 }) : null;
      if (parent) {
        if (parent.kind !== before.kind) throw new DomainError(`The child warehouses of ${parent.name} are of Warehouse Type ${kindWord(parent.kind)}: ${before.name} is ${kindWord(before.kind)}`, 422);
        const tree = await this.treeOf(ctx, before.plantId);
        if (parent.id === id || descendantsOf(tree, id).has(parent.id)) throw new DomainError(`${before.name} can't be its own parent, or a child of one of its own child warehouses`, 422);
      }
      const was = before.parentId ? (await ctx.tx.select({ name: storageLocations.name }).from(storageLocations).where(eq(storageLocations.id, before.parentId)).limit(1))[0]?.name ?? null : null;
      changes.push({ field: 'parent', from: was, to: parent?.name ?? null });
    }
    if (isGroup !== before.isGroup) {
      if (isGroup) {
        if (GROUPLESS.includes(before.kind as LocationKind)) throw new DomainError(`A ${kindWord(before.kind)} warehouse is made by the platform and is never a group`, 422);
        const [moved] = await ctx.tx.select({ one: sql<number>`1` }).from(stockMovements).where(eq(stockMovements.storageLocationId, id)).limit(1);
        if (moved) throw new DomainError(`${before.name} has stock transactions: a warehouse with existing transactions can't be converted to a group. Add a group warehouse and move ${before.name} under it instead`, 409);
      } else {
        const [child] = await ctx.tx.select({ name: storageLocations.name }).from(storageLocations).where(eq(storageLocations.parentId, id)).limit(1);
        if (child) throw new DomainError(`${before.name} has child warehouses (${child.name}): a warehouse with child nodes can't be converted to a ledger`, 409);
      }
      changes.push({ field: 'isGroup', from: before.isGroup, to: isGroup });
    }
    if (changes.length) {
      await ctx.tx.update(storageLocations).set({ name, parentId, isGroup }).where(eq(storageLocations.id, id));
      await this.audit.record(ctx, { docType: 'STORAGE_LOCATION', docId: id, action: 'update', changes });
    }
    return { ...before, name, parentId, isGroup };
  }

  /** The group a location goes under: of this plant, a group, active when the location is */
  private async parentOf(ctx: Ctx, id: string, at: { plantId: string; active: boolean }) {
    const parent = await this.one(ctx.tx.select().from(storageLocations).where(eq(storageLocations.id, id)).limit(1), 'The group to put it under');
    if (parent.plantId !== at.plantId) throw new DomainError(`Parent Warehouse ${parent.name} is at another plant: a child warehouse stays in its parent's plant`, 422);
    if (!parent.isGroup) throw new DomainError(`Parent Warehouse ${parent.name} is not a group: only a group warehouse has child warehouses`, 422);
    if (at.active && parent.status !== 1) throw new DomainError(`Parent Warehouse ${parent.name} is disabled: an active warehouse can't be under it`, 422);
    return parent;
  }

  /** A plant's locations as a tree (every one, inactive too) */
  private treeOf(ctx: Ctx, plantId: string) {
    return ctx.tx.select({ id: storageLocations.id, name: storageLocations.name, parentId: storageLocations.parentId, isGroup: storageLocations.isGroup })
      .from(storageLocations).where(eq(storageLocations.plantId, plantId));
  }

  /**
   * The places stock is kept in, for a picker (every stock screen's location box): the active locations that are not
   * groups, each with its path ("Main store › Rack A › Bin 3"); a plant's only when asked
   */
  async stockPlaces(ctx: Ctx, opts: { plantId?: string } = {}) {
    const rows = await ctx.tx.select().from(storageLocations).where(opts.plantId ? eq(storageLocations.plantId, opts.plantId) : undefined).orderBy(asc(storageLocations.code));
    const plantCodes = new Map((await ctx.tx.select({ id: plants.id, code: plants.code }).from(plants)).map((p) => [p.id, p.code]));
    const paths = locationPaths(rows, plantCodes);
    return rows.filter((l) => l.status === 1 && !l.isGroup).map((l) => ({ ...l, path: paths.get(l.id) ?? l.name }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  private async hasStock(ctx: Ctx, where: ReturnType<typeof eq>) {
    const [held] = await ctx.tx.select({ one: sql<number>`1` }).from(stockBalances).where(and(where, ne(stockBalances.quantity, '0'))).limit(1);
    return !!held;
  }

  /** Deactivated, never deleted: refused while it holds stock, and for the company's last active plant */
  async setPlantStatus(ctx: Ctx, id: string, status: unknown, reason?: string) {
    const to = statusOf(status);
    const before = await this.one(ctx.tx.select().from(plants).where(eq(plants.id, id)).limit(1), 'Plant');
    if (before.status === to) return before;
    if (to === 0) {
      if (!reason?.trim()) throw new DomainError('Give a reason to deactivate a plant', 422);
      if (await this.hasStock(ctx, eq(stockBalances.plantId, id))) throw new DomainError(`${before.name} still holds stock: move it out first`, 409);
      const [other] = await ctx.tx.select({ id: plants.id }).from(plants).where(and(eq(plants.companyId, before.companyId), eq(plants.status, 1), ne(plants.id, id))).limit(1);
      if (!other) throw new DomainError(`${before.name} is the company's last active plant`, 409);
    }
    await ctx.tx.update(plants).set({ status: to }).where(eq(plants.id, id));
    await this.audit.record(ctx, { docType: 'PLANT', docId: id, action: 'update', reason: reason?.trim() || undefined, changes: [{ field: 'status', from: before.status, to }] });
    return { ...before, status: to };
  }

  /** Deactivated, never deleted: refused while it holds stock. A second active WIP or job worker's place is refused by the database */
  async setStorageLocationStatus(ctx: Ctx, id: string, status: unknown, reason?: string) {
    const to = statusOf(status);
    const before = await this.one(ctx.tx.select().from(storageLocations).where(eq(storageLocations.id, id)).limit(1), 'Storage location');
    if (before.status === to) return before;
    if (to === 0) {
      if (!reason?.trim()) throw new DomainError('Give a reason to deactivate a storage location', 422);
      if (await this.hasStock(ctx, eq(stockBalances.storageLocationId, id))) throw new DomainError(`${before.name} still holds stock: move it out first`, 409);
      const [child] = await ctx.tx.select({ name: storageLocations.name }).from(storageLocations).where(and(eq(storageLocations.parentId, id), eq(storageLocations.status, 1))).limit(1);
      if (child) throw new DomainError(`${before.name} has active child warehouses (${child.name}): disable them first`, 409);
    } else if (before.parentId) {
      const [parent] = await ctx.tx.select({ name: storageLocations.name, status: storageLocations.status }).from(storageLocations).where(eq(storageLocations.id, before.parentId)).limit(1);
      if (parent && parent.status !== 1) throw new DomainError(`Parent Warehouse ${parent.name} is disabled: enable it first, or move ${before.name} out of it`, 409);
    }
    await uniqueOr(ctx.tx.update(storageLocations).set({ status: to }).where(eq(storageLocations.id, id)), 'This plant already has an active place of this kind');
    await this.audit.record(ctx, { docType: 'STORAGE_LOCATION', docId: id, action: 'update', reason: reason?.trim() || undefined, changes: [{ field: 'status', from: before.status, to }] });
    return { ...before, status: to };
  }

  /** A free code for a place made by the platform: the one wanted, else with -2, -3 … */
  private async freeCode(ctx: Ctx, plantId: string, wanted: string) {
    const used = new Set((await ctx.tx.select({ code: storageLocations.code }).from(storageLocations).where(eq(storageLocations.plantId, plantId))).map((r) => r.code));
    const base = wanted.replace(/[^A-Z0-9_-]/g, '').slice(0, 16) || 'LOC';
    for (let n = 1; n < 100; n += 1) { const code = n === 1 ? base : `${base}-${n}`; if (!used.has(code)) return code; }
    throw new DomainError(`No free storage location code like ${base}`, 409);
  }

  /** The plant's work in process (one per plant), made the first time a manufacturing document needs it */
  async wipOf(ctx: Ctx, plantId: string) {
    const [found] = await ctx.tx.select().from(storageLocations).where(and(eq(storageLocations.plantId, plantId), eq(storageLocations.kind, 'wip'), eq(storageLocations.status, 1), eq(storageLocations.isGroup, false))).limit(1);
    if (found) return found;
    return this.createStorageLocation(ctx, { plantId, code: await this.freeCode(ctx, plantId, 'WIP'), name: LOCATION_KINDS.wip, kind: 'wip' });
  }

  /** What is on its way to a plant (one place per plant, SAP: stock in transit is the receiving plant's), made the first time */
  async transitOf(ctx: Ctx, plantId: string) {
    return this.firstOrMade(ctx, plantId, 'transit', 'TRANSIT', LOCATION_KINDS.transit);
  }

  /**
   * The places a plant's manufacturing posts to (backend/docs/manufacturing-erp-flow.md, F1; ERPNext: the default work in
   * progress, finished goods and scrap warehouses): its work in process (one per plant), its finished goods store and its
   * scrap yard, each the first active one by code and made the first time it is needed; its production floor (floor
   * stock: inks, glue) when it has one, never made here
   */
  async manufacturingPlaces(ctx: Ctx, plantId: string) {
    const wip = await this.wipOf(ctx, plantId);
    const fg = await this.firstOrMade(ctx, plantId, 'fg', 'FG', 'Finished goods store');
    const scrap = await this.firstOrMade(ctx, plantId, 'scrap', 'SCRAP', 'Scrap yard');
    const [production] = await ctx.tx.select().from(storageLocations)
      .where(and(eq(storageLocations.plantId, plantId), eq(storageLocations.kind, 'production'), eq(storageLocations.status, 1), eq(storageLocations.isGroup, false))).orderBy(asc(storageLocations.code)).limit(1);
    return { wip, fg, scrap, production: production ?? null };
  }

  /** The plant's quarantine (its first in use, by code), or null: every rejected or returned piece goes to the same one */
  async quarantineOf(ctx: Ctx, plantId: string) {
    const [q] = await ctx.tx.select().from(storageLocations)
      .where(and(eq(storageLocations.plantId, plantId), eq(storageLocations.kind, 'quarantine'), eq(storageLocations.status, 1), eq(storageLocations.isGroup, false))).orderBy(asc(storageLocations.code)).limit(1);
    return q ?? null;
  }

  private async firstOrMade(ctx: Ctx, plantId: string, kind: 'fg' | 'scrap' | 'transit', code: string, name: string) {
    const [found] = await ctx.tx.select().from(storageLocations)
      .where(and(eq(storageLocations.plantId, plantId), eq(storageLocations.kind, kind), eq(storageLocations.status, 1), eq(storageLocations.isGroup, false))).orderBy(asc(storageLocations.code)).limit(1);
    if (found) return found;
    return this.createStorageLocation(ctx, { plantId, code: await this.freeCode(ctx, plantId, code), name, kind });
  }

  /** A job worker's place at the plant (one per job worker and plant), made the first time it is needed */
  async vendorPlaceOf(ctx: Ctx, plantId: string, supplier: { id: string; code: string; name: string }) {
    const [found] = await ctx.tx.select().from(storageLocations).where(and(
      eq(storageLocations.plantId, plantId), eq(storageLocations.kind, 'vendor'), eq(storageLocations.supplierId, supplier.id), eq(storageLocations.status, 1), eq(storageLocations.isGroup, false),
    )).limit(1);
    if (found) return found;
    return this.createStorageLocation(ctx, { plantId, code: await this.freeCode(ctx, plantId, `JW-${supplier.code.toUpperCase()}`), name: `${supplier.name} (job work)`, kind: 'vendor', supplierId: supplier.id });
  }

  /** Companies with their plants and storage locations */
  async structure(ctx: Ctx) {
    const [cs, ps, ls] = await Promise.all([
      ctx.tx.select().from(companies).orderBy(asc(companies.code)),
      ctx.tx.select().from(plants).orderBy(asc(plants.code)),
      ctx.tx.select().from(storageLocations).orderBy(asc(storageLocations.code)),
    ]);
    // Each location with its warehouse name as ERPNext shows it (Rack A - AHD, the tree's node) and its path
    // (Stores - AHD › Rack A › Bin 3, the pickers)
    const paths = locationPaths(ls, new Map(ps.map((p) => [p.id, p.code])));
    return cs.map((c) => ({
      ...c,
      plants: ps.filter((p) => p.companyId === c.id).map((p) => ({ ...p, storageLocations: ls.filter((l) => l.plantId === p.id).map((l) => ({ ...l, warehouseName: warehouseName(l.name, p.code), path: paths.get(l.id) ?? l.name })) })),
    }));
  }
}
