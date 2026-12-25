import { Body, Get, Param, Post, Put, Query, Type } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { and, asc, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import { likeText } from '../../../common/like';
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';
import { Principal } from '../../../core/authz/authz';
import { Ctx, DbService } from '../../../db/db.service';
import { addresses, categories, changeLog, clients, coatingStandards, departments, documents, holidayLists, items, laminationFilmStandards, machines,orderModes, ordersReceived, paperTypes, paymentTermsTemplates, priceLists, processOptions, products, suppliers, tools, users } from '../../../db/schema';
import { clientAddressesOf } from '../../../modules/masters/address-views';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { CategoriesService } from '../../../modules/masters/categories.service';
import { ClientsService } from '../../../modules/masters/clients.service';
import { MachinesService } from '../../../modules/masters/machines.service';
import { OrderModesService } from '../../../modules/masters/order-modes.service';
import { PaperTypesService } from '../../../modules/masters/paper-types.service';
import { ProcessOptionsService, ProcessOptionKind } from '../../../modules/masters/process-options.service';
import { ProductsService } from '../../../modules/masters/products.service';
import { FinishStandardKind, FinishStandardsService } from '../../../modules/masters/finish-standards.service';
import { optionIdByName } from '../../../modules/masters/process-option-views';
import { ToolsService } from '../../../modules/masters/tools.service';
import { platformId, platformIds } from '../../compat-ids';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { collectPages, mongoIds, oldListQuery, OldPage } from '../../compat-shapes';
import { platformListStatus } from '../../admin/admin-shapes';
import { pickerList } from '../../inventory/masters/pick';
import { readAs, runAs } from '../orders-shared';
import {
  addressesIn, CodePrefixes, dropdownStatus, idsIn, linkedId, machineInput, oldCategory, oldClient, oldClientRow, oldHistoryRow, oldMachine, oldOption, oldOrderMode,
  oldPaperType, oldProduct, oldTool, paperTypeInput, productInput, reasonOf, sendsAddresses, statusSent, TOOL_OF_PATH, toolInput, ToolPath, withoutPrefix, withPrefix, clientInput,
} from './master-shapes';
import { SettingsService } from '../../../core/settings/settings.service';
import { abbreviation, CATEGORY_CODE_PREFIX, categoryCodeFromName, PAPER_TYPE_CODE_PREFIX } from '../../../modules/masters/domain/categories';

type Row = Record<string, unknown>;
type WithId = PgTable & { id: AnyPgColumn };
/** The reason a deactivation from the current screens records when they send none */
const DEACTIVATED = 'Deactivated on the screens';
/** The largest dropdown the current app answers (its getDropdown) */
const DROPDOWN_MAX = 5000;

/**
 * One master's compat routes, as the current app's /admin/<path> (main:backend/modules/master): the list (active and
 * inactive by default, its search; the screens' big limits read page by page), the dropdown (active, status=all both:
 * a plain array), the record, create (201) and the edit (PUT: the fields, and status: 0 / 1 / the list's Cancel 3 as
 * the platform's deactivate / activate with the reason). Each master's platform service and rights.
 */
interface MasterSpec {
  path: string;
  right: string;
  one: string;
  many: string;
  table: WithId;
  service: Type;
  /** The platform list's own filters from the screens' query */
  extra?: (ctx: Ctx, query: Row) => Promise<Row>;
  list: (svc: any, ctx: Ctx, q: Row) => Promise<OldPage<Row>>; // eslint-disable-line @typescript-eslint/no-explicit-any
  rows?: (ctx: Ctx, rows: Row[], dropdown: boolean) => Promise<Row[]>;
  get: (svc: any, ctx: Ctx, id: string) => Promise<Row>; // eslint-disable-line @typescript-eslint/no-explicit-any
  create: (svc: any, ctx: Ctx, body: Row, prefixes: CodePrefixes) => Promise<{ id: string }>; // eslint-disable-line @typescript-eslint/no-explicit-any
  update: (svc: any, ctx: Ctx, id: string, body: Row, reason: string | undefined, prefixes: CodePrefixes) => Promise<unknown>; // eslint-disable-line @typescript-eslint/no-explicit-any
  setStatus: (svc: any, ctx: Ctx, id: string, status: number, reason: string | undefined) => Promise<unknown>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** prefixes: the category and paper type code prefixes the screens show (settings) */
  shape: (row: Row, dropdown: boolean, prefixes: CodePrefixes) => Row;
  /**
   * The fields a holder of the pick right only gets on the list (the app shell's preload, lead decision 2026-11-01):
   * what its consumers read (MasterDataContext keeps _id, name / productName / clientName, the codes, client,
   * category, paperType and status of each row; the Order Received list reads a category's allowedPaperTypes)
   */
  pick: string[];
  /**
   * ?status=all is every row, active and inactive (no list screen reads this master with the Active tab's 'all'):
   * the forms naming what a document already chose read the options this way. A picker still gets the active ones
   */
  allMeansAll?: boolean;
}

const keep = (fields: string[]) => (row: Row): Row => Object.fromEntries(['_id', 'id', ...fields, 'status'].filter((f) => f in row).map((f) => [f, row[f]]));

/** Whether a body changes more than its status (an edit that only deactivates changes nothing else) */
const fieldsOf = (body: Row) => Object.keys(body).filter((k) => !['status', 'isRevoked', 'cancelReason', 'editReasons', '_editReasons', 'reasonForEdit', 'editReason', 'reason', '_id', 'id', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy'].includes(k));

const masterController = (spec: MasterSpec): Type => {
  @CompatController(spec.path)
  class CompatMasterController {
    private readonly svc: unknown;
    private readonly settings: SettingsService;

    constructor(private readonly db: DbService, moduleRef: ModuleRef) {
      this.svc = moduleRef.get(spec.service, { strict: false });
      this.settings = moduleRef.get(SettingsService, { strict: false });
    }

    private async page(ctx: Ctx, query: Row, status: string, dropdown: boolean) {
      const q = oldListQuery(query);
      const extra = spec.extra ? await spec.extra(ctx, query) : {};
      const asked = dropdown ? { page: query.page ?? 1, limit: query.limit ?? DROPDOWN_MAX } : query;
      const got = await collectPages<Row>(asked, (page, limit) => spec.list(this.svc, ctx, { ...extra, q: q.search || undefined, status, page: String(page), limit: String(limit) }));
      const rows = spec.rows ? await spec.rows(ctx, got.data, dropdown) : got.data;
      const prefixes = await codePrefixesOf(this.settings, ctx);
      return { ...got, data: rows.map((r) => spec.shape(r, dropdown, prefixes)) };
    }

    /**
     * The list. The current app's Active tab shows active rows only (a Cancel takes a row off it), its Deleted tab the
     * others (S4's rule). The app shell's preload with the pick right only: the active rows, their pick fields
     */
    @Get()
    @RequirePermission([`${spec.right}_read`, `${spec.right}_pick`])
    async list(@Auth() who: Principal, @Query() query: Row) {
      const ask = pickerList(who, `${spec.right}_read`, query);
      const every = spec.allMeansAll && ask.full && String(query.status ?? '').trim().toLowerCase() === 'all';
      const status = every ? 'all' : platformListStatus(ask.query.status);
      const page = status === null
        ? { data: [], pagination: { total: 0, page: 1, limit: Number(query.limit) || 10, totalPages: 0, hasNextPage: false, hasPrevPage: false } }
        : await readAs(this.db, who, (ctx) => this.page(ctx, ask.query, status, !ask.full));
      return oldOk(`${spec.many} fetched successfully`, mongoIds(ask.full ? page : { ...page, data: page.data.map(keep(spec.pick)) }));
    }

    @Get('dropdown')
    @RequirePermission(`${spec.right}_read`)
    async dropdown(@Auth() who: Principal, @Query() query: Row) {
      const page = await readAs(this.db, who, (ctx) => this.page(ctx, query, dropdownStatus(typeof query.status === 'string' ? query.status : undefined), true));
      return oldOk(`${spec.many} fetched for dropdown`, mongoIds(page.data));
    }

    @Get(':id')
    @RequirePermission(`${spec.right}_read`)
    async get(@Auth() who: Principal, @Param('id') id: string) {
      const doc = await readAs(this.db, who, async (ctx) => spec.shape(await spec.get(this.svc, ctx, await platformId(ctx.tx, spec.table, id, `${spec.one} not found`)), false, await codePrefixesOf(this.settings, ctx)));
      return oldOk(`${spec.one} fetched successfully`, mongoIds(doc));
    }

    @Post()
    @RequirePermission(`${spec.right}_create`)
    async create(@Auth() who: Principal, @Body() body: Row) {
      const doc = await runAs(this.db, who, async (ctx) => {
        const prefixes = await codePrefixesOf(this.settings, ctx);
        const made = await spec.create(this.svc, ctx, body || {}, prefixes);
        // The current create always saves an active record, whatever status is sent
        return spec.shape(await spec.get(this.svc, ctx, made.id), false, prefixes);
      });
      return oldOk(`${spec.one} created successfully`, mongoIds(doc));
    }

    @Put(':id')
    @RequirePermission(`${spec.right}_update`)
    async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Row) {
      const b = body || {};
      const doc = await runAs(this.db, who, async (ctx) => {
        const uuid = await platformId(ctx.tx, spec.table, id, `${spec.one} not found`);
        const reason = reasonOf(b);
        const prefixes = await codePrefixesOf(this.settings, ctx);
        if (fieldsOf(b).length) await spec.update(this.svc, ctx, uuid, b, reason, prefixes);
        const status = statusSent(b);
        if (status !== undefined && Number((await spec.get(this.svc, ctx, uuid)).status) !== status) {
          // The current screens deactivate without a reason: the change document says where it was done
          await spec.setStatus(this.svc, ctx, uuid, status, reason ?? (status === 0 ? DEACTIVATED : undefined));
        }
        return spec.shape(await spec.get(this.svc, ctx, uuid), false, prefixes);
      });
      return oldOk(statusSent(b) === 0 && !fieldsOf(b).length ? `${spec.one} deleted successfully` : `${spec.one} updated successfully`, mongoIds(doc));
    }
  }
  Object.defineProperty(CompatMasterController, 'name', { value: `Compat${spec.many.replace(/[^A-Za-z]/g, '')}Controller` });
  return CompatMasterController;
};

/** The category and paper type code prefixes the screens show (settings; PARC- / PARPT- unless set) */
const codePrefixesOf = async (settings: SettingsService, ctx: Ctx): Promise<CodePrefixes> => ({
  category: (await settings.get<string>(ctx, CATEGORY_CODE_PREFIX)).value,
  paperType: (await settings.get<string>(ctx, PAPER_TYPE_CODE_PREFIX)).value,
});

/** Ids the screens send for one table, read as the platform's (none: undefined; an unknown one: the current 404) */
const idsFor = async (ctx: Ctx, table: WithId, values: unknown[], notFound: string) => platformIds(ctx.tx, table, values.filter((v) => v !== null && v !== undefined && v !== ''), notFound);

const PAPER_TYPE: MasterSpec = {
  path: 'paper-type', right: 'paperType', one: 'Paper type', many: 'Paper types', table: paperTypes, service: PaperTypesService,
  pick: ['name', 'code', 'allowsBinding', 'uncoated'],
  list: (s, ctx, q) => s.list(ctx, q), get: (s, ctx, id) => s.get(ctx, id),
  create: (s, ctx, b, p) => s.create(ctx, paperTypeInput(b, p)),
  update: (s, ctx, id, b, reason, p) => s.update(ctx, id, { ...paperTypeInput(b, p), reason }),
  setStatus: (s, ctx, id, st, reason) => s.setStatus(ctx, id, st, reason),
  shape: (r, _dropdown, p) => oldPaperType(r, p),
};

const categoryInput = async (ctx: Ctx, b: Row, p: CodePrefixes) => ({
  ...(b.name !== undefined ? { name: b.name as string } : {}),
  ...(b.code !== undefined && withoutPrefix(p.category, b.code) ? { code: withoutPrefix(p.category, b.code) } : {}),
  ...(b.sizeDimensions !== undefined ? { sizeDimensions: Number(b.sizeDimensions) } : {}),
  ...(b.processForm !== undefined ? { processForm: String(b.processForm) } : {}),
  ...(b.allowedPaperTypes !== undefined ? { paperTypeIds: await idsFor(ctx, paperTypes, idsIn(b.allowedPaperTypes), 'Paper type not found') } : {}),
});
const CATEGORY: MasterSpec = {
  path: 'category', right: 'category', one: 'Category', many: 'Categories', table: categories, service: CategoriesService,
  pick: ['name', 'code', 'allowedPaperTypes', 'sizeDimensions', 'processForm'],
  list: (s, ctx, q) => s.list(ctx, q),
  // The list's Used In Orders: the orders of each category on the page, in one count (not for a dropdown)
  rows: async (ctx, rows, dropdown) => {
    if (dropdown || !rows.length) return rows;
    const counts = await ctx.tx.select({ categoryId: ordersReceived.categoryId, n: sql<number>`count(*)::int` }).from(ordersReceived)
      .where(inArray(ordersReceived.categoryId, rows.map((r) => r.id as string))).groupBy(ordersReceived.categoryId);
    return rows.map((r) => ({ ...r, usedInOrders: counts.find((c) => c.categoryId === r.id)?.n ?? 0 }));
  },
  get: (s, ctx, id) => s.get(ctx, id),
  create: async (s, ctx, b, p) => s.create(ctx, await categoryInput(ctx, b, p)),
  update: async (s, ctx, id, b, reason, p) => s.update(ctx, id, { ...(await categoryInput(ctx, b, p)), reason }),
  setStatus: (s, ctx, id, st, reason) => s.setStatus(ctx, id, st, reason),
  shape: (r, dropdown, p) => oldCategory(r, { populated: !dropdown, prefixes: p }),
};

const ORDER_MODE: MasterSpec = {
  path: 'order-mode', right: 'orderMode', one: 'Order mode', many: 'Order modes', table: orderModes, service: OrderModesService,
  pick: ['name'],
  list: (s, ctx, q) => s.list(ctx, q), get: (s, ctx, id) => s.get(ctx, id),
  create: (s, ctx, b) => s.create(ctx, { name: b.name }),
  update: (s, ctx, id, b, reason) => s.update(ctx, id, { ...(b.name !== undefined ? { name: b.name } : {}), reason }),
  setStatus: (s, ctx, id, st, reason) => s.setStatus(ctx, id, st, reason),
  shape: (r) => oldOrderMode(r),
};

/**
 * A machine's department as the form sends it: its id from the Department master (owner 2026-11-21); an older body's
 * underDepartment (its name) is found in the master, and one the master has not is refused, never dropped in silence
 */
const machineDepartment = async (ctx: Ctx, b: Row) => {
  if (b.departmentId !== undefined) return { departmentId: b.departmentId ? await platformId(ctx.tx, departments, b.departmentId, 'Department not found') : null };
  const name = typeof b.underDepartment === 'string' ? b.underDepartment.trim() : '';
  if (!name) return {};
  const words = name.toLowerCase().replace(/[-_\s]+/g, ' ');
  const [d] = await ctx.tx.select({ id: departments.id }).from(departments)
    .where(and(eq(departments.status, 1), sql`lower(regexp_replace(trim(${departments.name}), '[-_\\s]+', ' ', 'g')) = ${words}`)).limit(1);
  if (!d) throw new CompatError(400, `Department ${name} is not in Master › Department: choose one from the list`);
  return { departmentId: d.id };
};

/** A machine's own Holiday List (ERPNext: Workstation › Holiday List; 0234) as the form sends it: its id, or none ("") */
const machineHolidayList = async (ctx: Ctx, b: Row) => {
  if (b.holidayListId === undefined) return {};
  return { holidayListId: b.holidayListId ? await platformId(ctx.tx, holidayLists, b.holidayListId, 'Holiday List not found') : null };
};

/** What an option's form sends beyond its name: a coating's plate, a lamination's role, a pasting's glue, the categories it is for */
const optionExtras = async (ctx: Ctx, kind: string, b: Row) => ({
  ...(kind === 'coating' && b.needsPlate !== undefined ? { needsPlate: b.needsPlate === true || b.needsPlate === 'true' } : {}),
  ...(b.role !== undefined ? { role: (b.role as string | null) || null } : {}),
  ...(b.categoryIds !== undefined ? { categoryIds: await idsFor(ctx, categories, idsIn(b.categoryIds), 'Category not found') } : {}),
  // A pasting option's glue (owner's master-table PDF): so many side seams, and its glue item
  ...(kind === 'pesting' && b.glueFactor !== undefined ? { glueFactor: b.glueFactor } : {}),
  ...(kind === 'pesting' && b.glueItemId !== undefined ? { glueItemId: b.glueItemId ? await platformId(ctx.tx, items, String(b.glueItemId), 'Glue item not found') : null } : {}),
});
const option = (kind: ProcessOptionKind, one: string, many: string, path: string = kind): MasterSpec => ({
  path, right: kind, one, many, table: processOptions, service: ProcessOptionsService,
  // The order form's preload (pick right only): what it offers each option for, and a lamination's role
  pick: ['name', 'role', 'categoryIds', 'needsPlate'],
  // Only Process Options lists them (its own tabs): the Job Sheet and Job Card name an option chosen before it was made inactive
  allMeansAll: true,
  list: (s, ctx, q) => s.list(ctx, { ...q, kind }),
  get: async (s, ctx, id) => {
    const o = await s.get(ctx, id);
    if (o.kind !== kind) throw new CompatError(404, `${one} not found`);
    return o;
  },
  create: async (s, ctx, b) => s.create(ctx, { kind, name: b.name, ...(await optionExtras(ctx, kind, b)) }),
  update: async (s, ctx, id, b, reason) => s.update(ctx, id, { ...(b.name !== undefined ? { name: b.name } : {}), ...(await optionExtras(ctx, kind, b)), reason }),
  setStatus: (s, ctx, id, st, reason) => s.setStatus(ctx, id, st, reason),
  shape: (r) => oldOption(r),
});

/** A client's addresses (the list rows carry their office and factory, as the current list and dropdown) */
const clientRows = async (ctx: Ctx, rows: Row[]) => {
  if (!rows.length) return rows;
  // Its active addresses (Address with its Links, 0217), in its order
  const list = await clientAddressesOf(ctx, rows.map((r) => r.id as string), { activeOnly: true });
  return rows.map((r) => ({ ...r, addresses: list.filter((a) => a.clientId === r.id) }));
};
const clientBody = async (ctx: Ctx, s: ClientsService, b: Row, beforeId?: string) => {
  const input: Row = clientInput(b);
  if (sendsAddresses(b)) {
    const before = beforeId ? await s.get(ctx, beforeId) : null;
    const office = before?.addresses.find((a) => a.kind === 'office')?.id ?? null;
    const factories = before?.addresses.filter((a) => a.kind === 'factory') ?? [];
    const units: (string | null)[] = [];
    for (const u of Array.isArray(b.factoryUnits) ? (b.factoryUnits as Row[]) : []) {
      const ref = linkedId(u?._id);
      units.push(ref ? await platformId(ctx.tx, addresses, ref).catch(() => null) : null);
    }
    const doc = before ? { ...oldClient(before as unknown as Row), ...b } : b;
    input.addresses = addressesIn(doc, { office, factory: factories[0]?.id ?? null, units });
  }
  // Its payment terms by the id the screens keep (Master › Payment Terms)
  if (typeof input.paymentTermsTemplateId === 'string') input.paymentTermsTemplateId = await platformId(ctx.tx, paymentTermsTemplates, input.paymentTermsTemplateId, 'Payment Terms Template not found (removed in the meantime?). Reload the page.');
  // Its default Price List by the id the screens keep (Master › Price List)
  if (typeof input.defaultPriceListId === 'string') input.defaultPriceListId = await platformId(ctx.tx, priceLists, input.defaultPriceListId, 'Price list not found (removed in the meantime?). Reload the page.');
  return input;
};
const CLIENT: MasterSpec = {
  path: 'client', right: 'client', one: 'Client', many: 'Clients', table: clients, service: ClientsService,
  pick: ['clientName', 'clientCode'],
  list: (s, ctx, q) => s.list(ctx, q),
  rows: (ctx, rows) => clientRows(ctx, rows),
  get: (s, ctx, id) => s.get(ctx, id),
  create: async (s, ctx, b) => s.create(ctx, await clientBody(ctx, s, b)),
  update: async (s, ctx, id, b, reason) => s.update(ctx, id, { ...(await clientBody(ctx, s, b, id)), reason }),
  setStatus: (s, ctx, id, st, reason) => s.setStatus(ctx, id, st, reason),
  shape: (r) => (Array.isArray(r.addresses) ? oldClientRow(r, r.addresses as never) : oldClient(r)),
};

const productBody = async (ctx: Ctx, b: Row, creating: boolean) => {
  const input: Row = productInput(b);
  if (creating && linkedId(b.category)) input.categoryId = await platformId(ctx.tx, categories, linkedId(b.category), 'Category not found');
  if (linkedId(b.client)) input.clientId = await platformId(ctx.tx, clients, linkedId(b.client), 'Client not found');
  if (typeof input.gsm === 'string') input.gsm = Number(input.gsm);
  if (typeof input.rate === 'string') input.rate = Number(input.rate);
  // Its box style by name, as the form keeps it: the platform keeps the option
  if (b.boxStyle !== undefined) input.boxStyleId = b.boxStyle === '' || b.boxStyle === null ? null : await optionIdByName(ctx, 'box_style', String(b.boxStyle));
  // Its packing item by id (Rev3 packing by pack size)
  if (b.packingItemId !== undefined) input.packingItemId = linkedId(b.packingItemId) ? await platformId(ctx.tx, items, linkedId(b.packingItemId) as string, 'Packing item not found') : null;
  return input;
};
const productFilters = async (ctx: Ctx, query: Row) => {
  const out: Row = {};
  const filter = oldListQuery(query).filter;
  for (const [field, table, key] of [['category', categories, 'categoryId'], ['client', clients, 'clientId']] as const) {
    const v = linkedId((filter as Row | null)?.[field] ?? query[field]);
    if (typeof v === 'string' && v) out[key] = await platformId(ctx.tx, table, v, `${field} not found`);
  }
  return out;
};
const PRODUCT: MasterSpec = {
  path: 'product', right: 'product', one: 'Product', many: 'Products', table: products, service: ProductsService,
  pick: ['productName', 'productCode', 'client', 'category'],
  extra: productFilters,
  list: (s, ctx, q) => s.list(ctx, q), get: (s, ctx, id) => s.get(ctx, id),
  create: async (s, ctx, b) => s.create(ctx, await productBody(ctx, b, true)),
  update: async (s, ctx, id, b, reason) => s.update(ctx, id, { ...(await productBody(ctx, b, false)), reason }),
  setStatus: (s, ctx, id, st, reason) => s.setStatus(ctx, id, st, reason),
  shape: (r, dropdown, p) => oldProduct(r, { populated: !dropdown, prefixes: p }),
};

const MACHINE: MasterSpec = {
  path: 'machine', right: 'machine', one: 'Machine', many: 'Machines', table: machines, service: MachinesService,
  // Its processes and place: a form choosing a press (a plate's printing machine) offers those that do it
  pick: ['machineName', 'machineIdentifier', 'operationKinds', 'placeKind'],
  list: (s, ctx, q) => s.list(ctx, q), get: (s, ctx, id) => s.get(ctx, id),
  // A press at a job worker is chosen on the Job Sheet too; the others list real machines only
  extra: async (_ctx, query) => (query.withOutside ? {} : { realOnly: true }),
  create: async (s, ctx, b) => s.create(ctx, { ...machineInput(b), ...(await machineDepartment(ctx, b)), ...(await machineHolidayList(ctx, b)) }),
  update: async (s, ctx, id, b, reason) => s.update(ctx, id, { ...machineInput(b), ...(await machineDepartment(ctx, b)), ...(await machineHolidayList(ctx, b)), reason }),
  setStatus: (s, ctx, id, st, reason) => s.setStatus(ctx, id, st, reason),
  shape: (r) => oldMachine(r),
};

/** A tool's client, supplier and product names (the current lists populate them) */
const toolRows = async (ctx: Ctx, rows: Row[]) => {
  const ids = (k: string) => [...new Set(rows.map((r) => r[k]).filter((v): v is string => typeof v === 'string'))];
  const names = async (table: WithId & { name: AnyPgColumn }, list: string[]) => (list.length
    ? new Map((await ctx.tx.select({ id: table.id, name: table.name }).from(table).where(inArray(table.id, list))).map((x) => [x.id as string, x.name as string])) : new Map<string, string>());
  const [c, s, p] = await Promise.all([names(clients, ids('clientId')), names(suppliers, ids('supplierId')), names(products, ids('productId'))]);
  return rows.map((r) => ({ ...r, clientName: c.get(r.clientId as string) ?? null, supplierName: s.get(r.supplierId as string) ?? null, productName: p.get(r.productId as string) ?? null }));
};
const toolBody = async (ctx: Ctx, kind: (typeof TOOL_OF_PATH)[ToolPath], b: Row) => {
  const input: Row = toolInput(kind, b);
  if (b.clientName !== undefined) input.clientId = linkedId(b.clientName) ? await platformId(ctx.tx, clients, linkedId(b.clientName), 'Client not found') : null;
  if (b.vendorName !== undefined) input.supplierId = linkedId(b.vendorName) ? await platformId(ctx.tx, suppliers, linkedId(b.vendorName), 'Vendor not found') : null;
  if (b.productId !== undefined) input.productId = linkedId(b.productId) ? await platformId(ctx.tx, products, linkedId(b.productId), 'Product not found') : null;
  if (typeof input.ups === 'string') input.ups = Number(input.ups);
  return input;
};
const tool = (path: ToolPath, right: string, one: string, many: string): MasterSpec => {
  const kind = TOOL_OF_PATH[path];
  return {
    path, right, one, many, table: tools, service: ToolsService,
    pick: ['toolName', 'toolCode'],
    list: (s, ctx, q) => s.list(ctx, { ...q, kind }),
    rows: (ctx, rows) => toolRows(ctx, rows),
    get: async (s, ctx, id) => {
      const t = await s.get(ctx, id);
      if (t.kind !== kind) throw new CompatError(404, `${one} not found`);
      return (await toolRows(ctx, [t]))[0];
    },
    create: async (s, ctx, b) => s.create(ctx, { kind, ...(await toolBody(ctx, kind, b)) }),
    update: async (s, ctx, id, b, reason) => s.update(ctx, id, { ...(await toolBody(ctx, kind, b)), reason }),
    setStatus: (s, ctx, id, st, reason) => s.setStatus(ctx, id, st, reason),
    shape: (r) => oldTool(r),
  };
};

/**
 * The coating and lamination film masters (owner 2026-12-12, "everything from the PDF"): each row's figures, its
 * stock items and the process options it is for, named for the screens; the screens' ids as the platform's
 */
const ITEM_FIELDS = ['itemId', 'filmItemId', 'glueItemId'] as const;
const standardBody = async (ctx: Ctx, b: Row) => {
  const out: Row = { ...b };
  for (const f of ITEM_FIELDS) {
    if (b[f] === undefined) continue;
    const given = idsIn(b[f])[0];
    out[f] = given === undefined ? null : (await idsFor(ctx, items, [given], 'The item is not in the Item master'))[0];
  }
  if (b.optionIds !== undefined) out.optionIds = await idsFor(ctx, processOptions, idsIn(b.optionIds), 'Process option not found');
  return out;
};
const standardNames = async (ctx: Ctx, rows: Row[]) => {
  const itemIds = [...new Set(rows.flatMap((r) => ITEM_FIELDS.map((f) => r[f])).filter((x): x is string => typeof x === 'string'))];
  const optionIds = [...new Set(rows.flatMap((r) => (Array.isArray(r.optionIds) ? r.optionIds : [])))] as string[];
  const found = itemIds.length ? await ctx.tx.select({ id: items.id, name: items.name }).from(items).where(inArray(items.id, itemIds)) : [];
  const options = optionIds.length ? await ctx.tx.select({ id: processOptions.id, name: processOptions.name }).from(processOptions).where(inArray(processOptions.id, optionIds)) : [];
  return rows.map((r) => ({
    ...r,
    ...Object.fromEntries(ITEM_FIELDS.filter((f) => f in r).map((f) => [f.replace('Id', 'Name'), found.find((x) => x.id === r[f])?.name ?? null])),
    options: (Array.isArray(r.optionIds) ? r.optionIds : []).map((id: string) => ({ id, name: options.find((o) => o.id === id)?.name ?? null })),
  }));
};
const standard = (kind: FinishStandardKind, path: string, right: string, one: string, many: string): MasterSpec => ({
  path, right, one, many, table: kind === 'coating' ? coatingStandards : laminationFilmStandards, service: FinishStandardsService,
  pick: ['name'],
  list: (s, ctx, q) => s.list(ctx, kind, q),
  rows: (ctx, rows) => standardNames(ctx, rows),
  get: async (s, ctx, id) => (await standardNames(ctx, [await s.get(ctx, kind, id)]))[0],
  create: async (s, ctx, b) => s.create(ctx, kind, await standardBody(ctx, b)),
  update: async (s, ctx, id, b, reason) => s.update(ctx, kind, id, { ...(await standardBody(ctx, b)), reason }),
  setStatus: (s, ctx, id, st, reason) => s.setStatus(ctx, kind, id, st, reason),
  shape: (r) => r,
});

const SPECS = [
  PAPER_TYPE, CATEGORY, ORDER_MODE, CLIENT, PRODUCT, MACHINE,
  option('binding', 'Binding', 'Bindings'), option('coating', 'Coating', 'Coatings'), option('lamination', 'Lamination', 'Laminations'), option('pesting', 'Pesting', 'Pestings'),
  // Owner 2026-11-21: the emboss types an SOB chooses (not /emboss: that is the Emboss step's)
  option('emboss_type', 'Emboss type', 'Emboss types', 'emboss-type'),
  // The foils an SOB's side names (silver, golden …: were written in the form)
  option('foil_type', 'Foil type', 'Foil types', 'foil-type'),
  // The box styles an SOB and a product name, and the ArtWork's NVZ areas (were lists in the code)
  option('box_style', 'Box style', 'Box styles', 'box-style'), option('nvz', 'NVZ area', 'NVZ areas', 'nvz-area'),
  // A label SOB's type (Normal / Sticker: was a list in the form)
  option('label_type', 'Label type', 'Label types', 'label-type'),
  // The checks a design is checked against before it goes out (ArtWork › Prepress: were a list in the code)
  option('prepress_check', 'Prepress check', 'Prepress checks', 'prepress-check'),
  // The coating and lamination film masters of the owner's document (Master › Coating & Lamination)
  standard('coating', 'coating-standard', 'coating', 'Coating standard', 'Coating standards'), standard('film', 'lamination-film', 'lamination', 'Lamination film', 'Lamination film standards'),
  tool('offset-die', 'offsetDie', 'Offset die', 'Offset dies'), tool('emboss-block', 'embossBlock', 'Emboss Block', 'Emboss Blocks'), tool('foils-block', 'foilsBlock', 'Foils Block', 'Foils Blocks'),
];

/**
 * The masters' own extra routes, as the current app's: GET /category/all (every category, as its list), the next
 * client / product codes (a preview: the code is given on save), a product's rate and GSM history
 */
@CompatController()
export class CompatMasterExtrasController {
  constructor(
    private readonly db: DbService,
    private readonly categoriesSvc: CategoriesService,
    private readonly clientsSvc: ClientsService,
    private readonly productsSvc: ProductsService,
    private readonly settings: SettingsService,
  ) {}

  // The Process Master's routes: compat-process-master.controller.ts (owner 2026-11-19: one Process Master)

  /**
   * ?search: the stock items a master row may name (a coating / film standard's item, a pasting option's glue, a
   * product's packing item): active, no variants, not a finished good, not paper; first matches with their stock unit
   */
  @Get('master-items/material-options')
  @RequirePermission(['coating_read', 'lamination_read', 'pesting_read', 'product_read'])
  async materialOptions(@Auth() who: Principal, @Query('search') search?: string) {
    return oldOk('Materials', await readAs(this.db, who, async (ctx) => {
      const q = typeof search === 'string' ? search.trim() : '';
      const rows = await ctx.tx.select({ id: items.id, code: items.code, name: items.name, itemType: items.itemType, uom: items.stockUom }).from(items)
        .where(and(eq(items.status, 1), eq(items.hasVariants, false), ne(items.itemType, 'finished'), ne(items.itemType, 'paper'), q ? or(ilike(items.name, likeText(q)), ilike(items.code, likeText(q))) : undefined))
        .orderBy(asc(items.name)).limit(30);
      return mongoIds(rows);
    }));
  }

  @Get('category/all')
  @RequirePermission('category_read')
  async allCategories(@Auth() who: Principal, @Query() query: Row) {
    const status = platformListStatus(query.status) ?? '0';
    const { page, prefixes } = await readAs(this.db, who, async (ctx) => ({
      page: await collectPages<Row>({ page: 1, limit: query.limit ?? DROPDOWN_MAX }, (p, limit) => this.categoriesSvc.list(ctx, { status, page: String(p), limit: String(limit) }) as Promise<OldPage<Row>>),
      prefixes: await codePrefixesOf(this.settings, ctx),
    }));
    return oldOk('Categories fetched successfully', mongoIds(page.data.map((c) => oldCategory(c, { prefixes }))));
  }

  /**
   * ?name=: the code a new category of that name gets, as the screens show it (its prefix), the bare code, and the
   * category already using that code; code '' when the name gives none (then one must be typed)
   */
  @Get('category/next-code')
  @RequirePermission('category_create')
  async nextCategoryCode(@Auth() who: Principal, @Query() query: Row) {
    const data = await readAs(this.db, who, async (ctx) => {
      const derived = categoryCodeFromName(String(query.name ?? ''));
      const prefix = (await codePrefixesOf(this.settings, ctx)).category;
      const [used] = derived ? await ctx.tx.select({ name: categories.name }).from(categories).where(eq(categories.code, derived)).limit(1) : [];
      return { code: derived ? withPrefix(prefix, derived) : '', bare: derived ?? '', abbreviation: abbreviation(String(query.name ?? '')), prefix, usedBy: used?.name ?? null };
    });
    return oldOk('Next category code generated successfully', data);
  }

  /** ?name=: the code a new paper type of that name gets, as the screens show it (its prefix) */
  @Get('paper-type/next-code')
  @RequirePermission(['paperType_create', 'paperType_update'])
  async nextPaperTypeCode(@Auth() who: Principal, @Query() query: Row) {
    const data = await readAs(this.db, who, async (ctx) => {
      const bare = abbreviation(String(query.name ?? ''));
      const prefix = (await codePrefixesOf(this.settings, ctx)).paperType;
      return { code: bare ? withPrefix(prefix, bare) : '', bare, abbreviation: bare, prefix };
    });
    return oldOk('Next paper type code generated successfully', data);
  }

  @Get('client/next-code')
  @RequirePermission('client_create')
  async nextClientCode(@Auth() who: Principal) {
    const code = await runAs(this.db, who, (ctx) => this.clientsSvc.nextCode(ctx));
    return oldOk('Next client ID generated successfully', { clientCode: code });
  }

  @Get('product/next-code')
  @RequirePermission('product_create')
  async nextProductCode(@Auth() who: Principal, @Query() query: Row) {
    const code = await runAs(this.db, who, async (ctx) => {
      const ref = linkedId(query.category ?? query.categoryId);
      return this.productsSvc.nextCode(ctx, typeof ref === 'string' && ref ? await platformId(ctx.tx, categories, ref, 'Category not found') : undefined);
    });
    return oldOk('Next product code generated successfully', { productCode: code });
  }

  /** ?productId= | product= (a product's history), page, limit (limit=all: every row); newest first */
  @Get('product/rate-gsm-history')
  @RequirePermission('product_read')
  async rateHistory(@Auth() who: Principal, @Query() query: Row) {
    const page = await readAs(this.db, who, async (ctx) => {
      const ref = linkedId(query.productId ?? query.product);
      const productId = typeof ref === 'string' && ref ? await platformId(ctx.tx, products, ref, 'Product not found') : undefined;
      const all = String(query.limit) === 'all';
      // One product's history also has its orders' (owner decision 2026-12-21: the rate is kept on the order): read whole, merged, then paged
      const got = await collectPages<Row>({ page: all || productId ? 1 : query.page, limit: all || productId ? 100000 : query.limit }, (p, limit) => this.productsSvc.rateHistory(ctx, { productId, page: String(p), limit: String(limit) }) as unknown as Promise<OldPage<Row>>);
      const userIds = [...new Set(got.data.map((h) => h.userId).filter((v): v is string => typeof v === 'string'))];
      const names = userIds.length ? new Map((await ctx.tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds))).map((u) => [u.id, u.name])) : new Map<string, string>();
      const rows: Record<string, unknown>[] = got.data.map((h) => oldHistoryRow(h, names.get(h.userId as string) ?? null));
      const orders = productId ? await this.orderHistory(ctx, productId, String(query.includeOrders).toLowerCase() === 'true', rows) : null;
      if (!orders) return { ...got, data: rows };
      const more = orders.userIds.filter((u) => !names.has(u));
      if (more.length) for (const u of await ctx.tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, more))) names.set(u.id, u.name);
      const merged: Record<string, unknown>[] = [...rows, ...orders.rows.map(({ userId, ...r }) => ({ ...r, userName: names.get(userId ?? '') ?? 'User' }))];
      merged
        .sort((a, b) => new Date(b.createdAt as Date).getTime() - new Date(a.createdAt as Date).getTime());
      const limit = all ? Math.max(merged.length, 1) : Math.max(1, Math.min(Number(query.limit) || 10, 500));
      const pageNo = all ? 1 : Math.max(1, Number(query.page) || 1);
      const totalPages = Math.ceil(merged.length / limit);
      return {
        data: merged.slice((pageNo - 1) * limit, pageNo * limit),
        pagination: { total: merged.length, page: pageNo, limit, totalPages, hasNextPage: pageNo < totalPages, hasPrevPage: pageNo > 1 },
      };
    });
    return oldOk('Product rate and GSM history fetched successfully', mongoIds(page));
  }

  /**
   * A product's orders in its rate history, as the current app's: an order edited to another rate or GSM (and, with
   * includeOrders, quantity), and an order made at a rate or GSM other than the order before it. Cancelled orders are left out
   */
  private async orderHistory(ctx: Ctx, productId: string, includeOrders: boolean, productRows: Record<string, unknown>[]) {
    // A rate or GSM agreed on an order is already a line of the product's own history, naming the order: not again
    const refOf = (h: Record<string, unknown>) => String(h.rateRef ?? h.gsmRef ?? '').trim();
    const named = new Set(productRows.map(refOf).filter(Boolean));
    const sameMoment = (ref: string, at: Date) => productRows.find((h) => refOf(h) === ref && Math.abs(new Date(h.createdAt as Date).getTime() - at.getTime()) < 30000);
    const [product] = await ctx.tx.select({ code: products.code, name: products.name }).from(products).where(eq(products.id, productId)).limit(1);
    const productName = `${product?.code ? `${product.code} - ` : ''}${product?.name ?? ''}`.trim() || 'N/A';
    const list = await ctx.tx.select({ id: ordersReceived.id, number: documents.number, rate: ordersReceived.rate, gsm: ordersReceived.gsm, quantity: ordersReceived.quantity, at: documents.createdAt, by: documents.createdBy })
      .from(ordersReceived).innerJoin(documents, eq(documents.id, ordersReceived.id))
      .where(and(eq(ordersReceived.productId, productId), ne(documents.status, 'cancelled'))).orderBy(documents.createdAt);
    const numOf = (v: unknown) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
    type Out = Record<string, unknown> & { userId: string | null };
    const row = (id: string, at: Date, ref: string, userId: string | null, f: { oldRate: number | null; rate: number | null; oldGsm: number | null; gsm: number | null; oldQty: number | null; qty: number | null; reason: string | null }): Out => ({
      _id: id, productId, createdAt: at, productCode: product?.code ?? '', productName,
      oldQuantity: f.oldQty, quantity: f.qty, qtyChanged: f.oldQty !== null && f.oldQty !== f.qty,
      oldRate: f.oldRate, newRate: f.rate, rate: f.rate, rateChanged: f.oldRate !== null && f.oldRate !== f.rate,
      oldGsm: f.oldGsm, newGsm: f.gsm, gsm: f.gsm, gsmChanged: f.oldGsm !== null && f.oldGsm !== f.gsm,
      rateReason: f.reason, gsmReason: f.reason, rateEffectiveDate: null, gsmEffectiveDate: null,
      rateSource: 'Order Received', rateRef: ref, gsmSource: 'Order Received', gsmRef: ref, source: 'Order Received', userId,
    });
    const rows: Out[] = [];
    // Each order as it was made (before its own edits) against the order before it
    const edits = list.length ? await ctx.tx.select({ id: changeLog.id, docId: changeLog.docId, changes: changeLog.changes, reason: changeLog.reason, userId: changeLog.userId, at: changeLog.at })
      .from(changeLog).where(and(eq(changeLog.docType, 'OR'), eq(changeLog.action, 'update'), inArray(changeLog.docId, list.map((o) => o.id)))).orderBy(changeLog.seq) : [];
    const fieldOf = (changes: unknown, field: string) => (Array.isArray(changes) ? (changes as { field: string; from: unknown; to: unknown }[]) : []).find((c) => c.field === field);
    const firstOf = (orderId: string, field: 'rate' | 'gsm' | 'quantity', now: unknown) => {
      const first = edits.find((e) => e.docId === orderId && fieldOf(e.changes, field));
      return numOf(first ? fieldOf(first.changes, field)!.from : now);
    };
    type Made = { rate: number | null; gsm: number | null; qty: number | null };
    let before = null as Made | null;
    for (const o of list) {
      const made = { rate: firstOf(o.id, 'rate', o.rate), gsm: firstOf(o.id, 'gsm', o.gsm), qty: firstOf(o.id, 'quantity', o.quantity) };
      if (before) {
        const listed = named.has(o.number ?? '');
        const rateMoved = !listed && before.rate !== null && made.rate !== null && made.rate !== before.rate;
        const gsmMoved = !listed && before.gsm !== null && made.gsm !== null && made.gsm !== before.gsm;
        const qtyMoved = includeOrders && before.qty !== null && made.qty !== null && made.qty !== before.qty;
        if (rateMoved || gsmMoved || qtyMoved) {
          rows.push(row(`${o.id}-made`, o.at, o.number ?? '', o.by, {
            oldRate: rateMoved ? before.rate : null, rate: made.rate, oldGsm: gsmMoved ? before.gsm : null, gsm: made.gsm, oldQty: qtyMoved ? before.qty : null, qty: made.qty, reason: null,
          }));
        }
      }
      // The next order is compared with this one as it stands now (its own edits are listed below)
      before = { rate: numOf(o.rate) ?? before?.rate ?? null, gsm: numOf(o.gsm) ?? before?.gsm ?? null, qty: numOf(o.quantity) ?? before?.qty ?? null };
    }
    // Each edit of an order's rate or GSM (quantity: with includeOrders)
    for (const e of edits) {
      const o = list.find((x) => x.id === e.docId)!;
      const rate = fieldOf(e.changes, 'rate');
      const gsm = fieldOf(e.changes, 'gsm');
      const qty = includeOrders ? fieldOf(e.changes, 'quantity') : undefined;
      if (!rate && !gsm && !qty) continue;
      // Its rate or GSM is already the product's line of the same moment: the quantity goes on that line
      const same = sameMoment(o.number ?? '', e.at);
      if (same && (rate || gsm)) {
        if (qty) Object.assign(same, { oldQuantity: numOf(qty.from), quantity: numOf(qty.to), qtyChanged: true });
        continue;
      }
      rows.push(row(e.id, e.at, o.number ?? '', e.userId, {
        oldRate: rate ? numOf(rate.from) : null, rate: numOf(rate ? rate.to : o.rate), oldGsm: gsm ? numOf(gsm.from) : null, gsm: numOf(gsm ? gsm.to : o.gsm),
        oldQty: qty ? numOf(qty.from) : null, qty: numOf(qty ? qty.to : o.quantity), reason: e.reason,
      }));
    }
    return { rows, userIds: [...list.map((o) => o.by), ...edits.map((e) => e.userId)].filter((u): u is string => !!u) };
  }

  /**
   * The GST portal lookup (captcha, then the GSTIN's details): the platform calls no outside service (owner decision
   * to take, recorded in docs/compat-routes.md); the client form's own fields are typed
   */
  @Get('gst/getCaptcha')
  @RequirePermission('client_create')
  async gstCaptcha() {
    throw new CompatError(400, 'GST verification through the GST portal is not available: type the GST details');
  }

  @Post('gst/getGSTDetails')
  @RequirePermission('client_create')
  async gstDetails() {
    throw new CompatError(400, 'GST verification through the GST portal is not available: type the GST details');
  }
}

/** The masters' controllers: the extras first (their fixed paths before each master's /:id) */
export const MASTER_CONTROLLERS: Type[] = [CompatMasterExtrasController, ...SPECS.map(masterController)];
