import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { and, asc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { qualified } from '../../../db/sql-helpers';
import { AuditService } from '../../../core/audit/audit.service';
import { assertCan, Principal } from '../../../core/authz/authz';
import { scopeOfAny } from '../../../core/authz/data-scope';
import { WorkflowService } from '../../../core/workflow/workflow.service';
import { Ctx, DbService } from '../../../db/db.service';
import { items, plants, stockEntries, stockEntryTypes, storageLocations, users } from '../../../db/schema';
import { parsePaging } from '../../../common/paging';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { StockEntryInput, StockEntryRowInput, StockEntryService } from '../../../modules/stock/stock-entry.service';
import { OWN_ENTRY_PURPOSES, PURPOSE_POSTED_BY, PURPOSE_WORDS, purposeOf, StockEntryTypesService } from '../../../modules/stock/stock-entry-types.service';
import { CompatController, CompatError, OldStatus, oldOk } from '../../compat-http';
import { platformId } from '../../compat-ids';
import { mongoIds } from '../../compat-shapes';
import { plantFor, plantsFor } from '../../orders/orders-shared';
import { read, run } from '../shared';
import { masterListAsk, pageOfRows } from './master-list-ask';

type Body = Record<string, unknown>;
const reasonOf = (body: Body) => (typeof body?.reason === 'string' ? body.reason : undefined);
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** The names of who made, submitted, posted (the form's sidebar) and its change log */
const historyOf = async (ctx: Ctx, audit: AuditService, id: string) => {
  const changes = await audit.history(ctx, id);
  const ids = [...new Set(changes.flatMap((c) => (c.userId ? [c.userId] : [])))];
  const names = new Map(ids.length ? (await ctx.tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))).map((u) => [u.id, u.name]) : []);
  return changes.map((c) => ({ action: c.action, changes: c.changes, reason: c.reason, by: c.userId ? names.get(c.userId) ?? null : null, at: c.at }));
};

/**
 * Master › Stock Entry Types (ERPNext: Stock Entry Type; 0230), on StockEntryTypesService: the Job Sheet style list
 * (?filter= on typeStatus), one with its history, add, change (a standard type keeps its name and purpose), make
 * inactive / active. GET options: the active types of the purposes a Stock Entry is made for (?purpose=). The standard
 * types are made the first time the list is read. Rights: stockEntryType_read, _create, _update
 */
@CompatController('inventory/stock-entry-types')
export class CompatStockEntryTypesController {
  constructor(private readonly db: DbService, private readonly types: StockEntryTypesService, private readonly audit: AuditService) {}
  private idOf(ctx: Ctx, id: string) { return platformId(ctx.tx, stockEntryTypes, id, 'Stock Entry Type not found (removed in the meantime?). Reload the page.'); }

  @Get()
  @RequirePermission('stockEntryType_read')
  async list(@Auth() who: Principal, @Query() query: Body) {
    const ask = masterListAsk(query, 'typeStatus');
    await run(this.db, who, (ctx) => this.types.ensureStandard(ctx));
    return oldOk('Stock Entry Types', await read(this.db, who, async (ctx) => {
      const rows = mongoIds(await this.types.list(ctx, { statuses: ask.statuses, q: ask.q }));
      return ask.layout ? pageOfRows(rows, query) : rows;
    }));
  }

  /** The purposes in ERPNext's words, and the types a Stock Entry may take (active, of its purposes) */
  @Get('options')
  @RequirePermission(['stockEntry_read', 'stockEntry_create', 'stockEntryType_read'])
  async options(@Auth() who: Principal, @Query() query: Body) {
    await run(this.db, who, (ctx) => this.types.ensureStandard(ctx));
    const purposes = text(query.purpose) ? [purposeOf(query.purpose)] : [...OWN_ENTRY_PURPOSES];
    return oldOk('Stock Entry Types', await read(this.db, who, async (ctx) => ({
      purposes: Object.entries(PURPOSE_WORDS).map(([value, label]) => ({ value, label, postedBy: PURPOSE_POSTED_BY[value as keyof typeof PURPOSE_POSTED_BY], onItsOwn: OWN_ENTRY_PURPOSES.includes(value as never) })),
      types: mongoIds((await this.types.list(ctx, { statuses: [1], purposes })).map((t) => ({ id: t.id, name: t.name, purpose: t.purpose, purposeLabel: t.purposeLabel, isStandard: t.isStandard }))),
    })));
  }

  @Get(':id')
  @RequirePermission('stockEntryType_read')
  async one(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Stock Entry Type', await read(this.db, who, async (ctx) => {
      const row = await this.types.get(ctx, await this.idOf(ctx, id));
      return mongoIds({ ...row, history: await historyOf(ctx, this.audit, row.id) });
    }));
  }

  @Post()
  @RequirePermission('stockEntryType_create')
  async create(@Auth() who: Principal, @Body() body: Body) {
    return oldOk('Stock Entry Type added', await run(this.db, who, async (ctx) => mongoIds(await this.types.create(ctx, { name: body?.name, purpose: body?.purpose, reason: reasonOf(body) }))));
  }

  @Put(':id')
  @RequirePermission('stockEntryType_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Stock Entry Type saved', await run(this.db, who, async (ctx) => mongoIds(await this.types.update(ctx, await this.idOf(ctx, id), { name: body?.name, purpose: body?.purpose, reason: reasonOf(body) }))));
  }

  @Post(':id/status')
  @HttpCode(200)
  @RequirePermission('stockEntryType_update')
  async status(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Stock Entry Type status changed', await run(this.db, who, async (ctx) => mongoIds(await this.types.setStatus(ctx, await this.idOf(ctx, id), Number(body?.status), reasonOf(body)))));
  }
}

/**
 * Stock Entry (ERPNext: Stock Entry; 0231) on StockEntryService: the list (?status, purpose, stockEntryTypeId, plantId,
 * q, fromDate, toDate, page, limit), one (with its approvals and history), make / edit a draft, submit, approve,
 * reject, post, cancel and amend. Ids as the screens keep them. Rights: stockEntry_read, _create, _update, _approve,
 * _post (the service checks each at the entry's company and plant)
 */
@CompatController('inventory/stock-entries')
export class CompatStockEntriesController {
  constructor(private readonly db: DbService, private readonly entries: StockEntryService, private readonly workflow: WorkflowService, private readonly audit: AuditService) {}
  private idOf(ctx: Ctx, id: string) { return platformId(ctx.tx, stockEntries, id, 'Stock Entry not found (removed in the meantime?). Reload the page.'); }

  /** The form's body as the service's input, every id the platform's */
  private async input(ctx: Ctx, who: Principal, body: Body, isNew: boolean): Promise<StockEntryInput> {
    const opt = async (table: Parameters<typeof platformId>[1], v: unknown, what: string) => (v === undefined ? undefined : v === null || v === '' ? null : platformId(ctx.tx, table, v, `${what} not found`));
    const out: StockEntryInput = {};
    if (isNew) out.plantId = await plantFor(ctx, who, 'stockEntry_create', body.plantId);
    if (body.stockEntryTypeId !== undefined) out.stockEntryTypeId = await opt(stockEntryTypes, body.stockEntryTypeId, 'Stock Entry Type');
    if (body.purpose !== undefined) out.purpose = text(body.purpose) || undefined;
    if (body.postingDate !== undefined) out.postingDate = text(body.postingDate) || null;
    if (body.fromStorageLocationId !== undefined) out.fromStorageLocationId = await opt(storageLocations, body.fromStorageLocationId, 'Default Source Warehouse');
    if (body.toStorageLocationId !== undefined) out.toStorageLocationId = await opt(storageLocations, body.toStorageLocationId, 'Default Target Warehouse');
    if (body.reasonCode !== undefined) out.reasonCode = text(body.reasonCode) || null;
    if (body.reasonText !== undefined) out.reasonText = (body.reasonText as string | null) ?? null;
    if (body.remarks !== undefined) out.remarks = (body.remarks as string | null) ?? null;
    if (Array.isArray(body.items)) {
      const rows: StockEntryRowInput[] = [];
      for (const [i, raw] of (body.items as Body[]).entries()) {
        const r = raw || {};
        const at = `Row ${i + 1}`;
        rows.push({
          itemId: await platformId(ctx.tx, items, r.itemId ?? r.item, `${at}: item not found`),
          sourceStorageLocationId: (await opt(storageLocations, r.sourceStorageLocationId, `${at}: source place`)) ?? null,
          targetStorageLocationId: (await opt(storageLocations, r.targetStorageLocationId, `${at}: target place`)) ?? null,
          batch: text(r.batch), stockType: text(r.stockType) || undefined, qty: Number(r.qty), uom: text(r.uom) || null,
          basicRate: r.basicRate === undefined || r.basicRate === null || r.basicRate === '' ? null : Number(r.basicRate),
          setBasicRateManually: r.setBasicRateManually === true, isFinishedItem: r.isFinishedItem === undefined ? undefined : r.isFinishedItem === true,
          expiryDate: text(r.expiryDate) || null, remarks: (r.remarks as string | null) ?? null,
        });
      }
      out.items = rows;
    }
    return out;
  }

  private async one(ctx: Ctx, id: string) {
    const se = await this.entries.get(ctx, id);
    const ids = [se.createdBy, se.submittedBy, se.postedBy].filter((x): x is string => !!x);
    const names = new Map(ids.length ? (await ctx.tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))).map((u) => [u.id, u.name]) : []);
    return mongoIds({
      ...se, createdByName: se.createdBy ? names.get(se.createdBy) ?? null : null, submittedByName: se.submittedBy ? names.get(se.submittedBy) ?? null : null,
      postedByName: se.postedBy ? names.get(se.postedBy) ?? null : null, approvals: await this.workflow.history(ctx, id), history: await historyOf(ctx, this.audit, id),
    });
  }

  @Get()
  @RequirePermission('stockEntry_read')
  async list(@Auth() who: Principal, @Query() q: Body) {
    return oldOk('Stock Entries', await read(this.db, who, async (ctx) => {
      const plantId = text(q.plantId) ? await platformId(ctx.tx, plants, q.plantId, 'Plant not found') : undefined;
      const stockEntryTypeId = text(q.stockEntryTypeId) ? await platformId(ctx.tx, stockEntryTypes, q.stockEntryTypeId, 'Stock Entry Type not found') : undefined;
      // The list's tab (docStatus: the list layout sends a status of its own)
      const asked = text(q.docStatus) || text(q.status);
      const status = asked && asked !== 'all' ? asked : undefined;
      return mongoIds(await this.entries.list(ctx, { status, purpose: text(q.purpose) || undefined, stockEntryTypeId, plantId, q: text(q.q) || text(q.search) || undefined, fromDate: text(q.fromDate) || undefined, toDate: text(q.toDate) || undefined },
        scopeOfAny(who, ['stockEntry_read']), parsePaging({ page: q.page as string, limit: q.limit as string })));
    }));
  }

  /** The plants the user makes entries at (the form's Plant box) */
  @Get('plants')
  @RequirePermission('stockEntry_create')
  async plants(@Auth() who: Principal) {
    return oldOk('Plants', await read(this.db, who, async (ctx) => mongoIds(await plantsFor(ctx, who, 'stockEntry_create'))));
  }

  /** The form's places: a plant's active storage locations at the lowest level (stock posts only there), with their kind */
  @Get('places')
  @RequirePermission(['stockEntry_create', 'stockEntry_update'])
  async places(@Auth() who: Principal, @Query() q: Body) {
    return oldOk('Places', await read(this.db, who, async (ctx) => {
      const plantId = await plantFor(ctx, who, 'stockEntry_create', q.plantId);
      const rows = await ctx.tx.select({ id: storageLocations.id, code: storageLocations.code, name: storageLocations.name, kind: storageLocations.kind }).from(storageLocations)
        .where(and(eq(storageLocations.plantId, plantId), eq(storageLocations.status, 1), eq(storageLocations.isGroup, false))).orderBy(asc(storageLocations.name));
      return mongoIds(rows);
    }));
  }

  /** The form's item box: active items whose name or code has the words (at most 30), each with its stock unit and units */
  @Get('items')
  @RequirePermission(['stockEntry_create', 'stockEntry_update'])
  async pickItems(@Auth() who: Principal, @Query() q: Body) {
    return oldOk('Items', await read(this.db, who, async (ctx) => {
      const words = text(q.q);
      const like = `%${words.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
      const rows = await ctx.tx.select({ id: items.id, code: items.code, name: items.name, stockUom: items.stockUom, uoms: sql<string[]>`array(select u.uom from item_uoms u where u.item_id = ${qualified(items.id)} order by u.uom)` })
        .from(items).where(and(eq(items.status, 1), words ? or(ilike(items.name, like), ilike(items.code, like)) : undefined)).orderBy(asc(items.name)).limit(30);
      return mongoIds(rows);
    }));
  }

  @Get(':id')
  @RequirePermission('stockEntry_read')
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Stock Entry', await read(this.db, who, async (ctx) => {
      const entryId = await this.idOf(ctx, id);
      const se = await this.entries.get(ctx, entryId);
      assertCan(who, 'stockEntry_read', { companyId: se.companyId, plantId: se.plantId }, 'see this Stock Entry');
      return this.one(ctx, entryId);
    }));
  }

  @Post()
  @OldStatus({ 409: 400 })
  @RequirePermission('stockEntry_create')
  async create(@Auth() who: Principal, @Body() body: Body) {
    return oldOk('Stock Entry saved as a draft', await run(this.db, who, async (ctx) => {
      const made = await this.entries.create(ctx, await this.input(ctx, who, body || {}, true), who);
      return this.one(ctx, made.id);
    }));
  }

  @Put(':id')
  @OldStatus({ 409: 400 })
  @RequirePermission('stockEntry_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Stock Entry saved', await run(this.db, who, async (ctx) => {
      const entryId = await this.idOf(ctx, id);
      await this.entries.update(ctx, entryId, await this.input(ctx, who, body || {}, false), who);
      return this.one(ctx, entryId);
    }));
  }

  /** One step of its life: submit, approve, reject, post, cancel (a reason), amend */
  @Post(':id/:action')
  @HttpCode(200)
  @OldStatus({ 409: 400 })
  @RequirePermission(['stockEntry_update', 'stockEntry_approve', 'stockEntry_post', 'stockEntry_create'])
  async act(@Auth() who: Principal, @Param('id') id: string, @Param('action') action: string, @Body() body: Body) {
    const done = await run(this.db, who, async (ctx) => {
      const entryId = await this.idOf(ctx, id);
      const comment = text(body?.reason) || text(body?.comment);
      switch (action) {
        case 'submit': await this.entries.submit(ctx, entryId, who); return this.one(ctx, entryId);
        case 'approve': await this.entries.decide(ctx, who, entryId, 'approve', comment || undefined); return this.one(ctx, entryId);
        case 'reject': await this.entries.decide(ctx, who, entryId, 'reject', comment || undefined); return this.one(ctx, entryId);
        case 'post': await this.entries.post(ctx, entryId, who); return this.one(ctx, entryId);
        case 'cancel': await this.entries.cancel(ctx, entryId, comment, who); return this.one(ctx, entryId);
        case 'amend': return this.one(ctx, (await this.entries.amend(ctx, entryId, who)).id);
        default: throw new CompatError(404, `No such step: ${action}`);
      }
    });
    const said: Record<string, string> = { submit: 'Stock Entry submitted for approval', approve: 'Stock Entry approved', reject: 'Stock Entry rejected', post: 'Stock Entry submitted to stock', cancel: 'Stock Entry cancelled', amend: 'Stock Entry amended as a new draft' };
    return oldOk(said[action] ?? 'Done', done);
  }
}
