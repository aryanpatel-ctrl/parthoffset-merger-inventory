import { Body, Get, Param, Post, Put, Query, Type } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';
import { Principal } from '../../../core/authz/authz';
import { Ctx, DbService } from '../../../db/db.service';
import { categories, clientAddresses, clients, departments, machines, orderModes, paperTypes, processOptions, products, suppliers, tools, users } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { CategoriesService } from '../../../modules/masters/categories.service';
import { ClientsService } from '../../../modules/masters/clients.service';
import { MachinesService } from '../../../modules/masters/machines.service';
import { OrderModesService } from '../../../modules/masters/order-modes.service';
import { PaperTypesService } from '../../../modules/masters/paper-types.service';
import { ProcessOptionsService, ProcessOptionKind } from '../../../modules/masters/process-options.service';
import { ProductsService } from '../../../modules/masters/products.service';
import { ToolsService } from '../../../modules/masters/tools.service';
import { platformId, platformIds } from '../../compat-ids';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { collectPages, mongoIds, oldListQuery, OldPage } from '../../compat-shapes';
import { platformListStatus } from '../../admin/admin-shapes';
import { pickerList } from '../../inventory/masters/pick';
import { readAs, runAs } from '../orders-shared';
import {
  addressesIn, dropdownStatus, idsIn, linkedId, machineInput, oldCategory, oldClient, oldClientRow, oldHistoryRow, oldMachine, oldOption, oldOrderMode,
  oldPaperType, oldProduct, oldTool, paperTypeInput, productInput, reasonOf, sendsAddresses, statusSent, TOOL_OF_PATH, toolInput, ToolPath, withoutPrefix, clientInput,
} from './master-shapes';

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
  create: (svc: any, ctx: Ctx, body: Row) => Promise<{ id: string }>; // eslint-disable-line @typescript-eslint/no-explicit-any
  update: (svc: any, ctx: Ctx, id: string, body: Row, reason: string | undefined) => Promise<unknown>; // eslint-disable-line @typescript-eslint/no-explicit-any
  setStatus: (svc: any, ctx: Ctx, id: string, status: number, reason: string | undefined) => Promise<unknown>; // eslint-disable-line @typescript-eslint/no-explicit-any
  shape: (row: Row, dropdown: boolean) => Row;
  /**
   * The fields a holder of the pick right only gets on the list (the app shell's preload, lead decision 2026-11-01):
   * what its consumers read (MasterDataContext keeps _id, name / productName / clientName, the codes, client,
   * category, paperType and status of each row; the Order Received list reads a category's allowedPaperTypes)
   */
  pick: string[];
}

const keep = (fields: string[]) => (row: Row): Row => Object.fromEntries(['_id', 'id', ...fields, 'status'].filter((f) => f in row).map((f) => [f, row[f]]));

/** Whether a body changes more than its status (an edit that only deactivates changes nothing else) */
const fieldsOf = (body: Row) => Object.keys(body).filter((k) => !['status', 'isRevoked', 'cancelReason', 'editReasons', '_editReasons', 'reasonForEdit', 'editReason', 'reason', '_id', 'id', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy'].includes(k));

const masterController = (spec: MasterSpec): Type => {
  @CompatController(spec.path)
  class CompatMasterController {
    private readonly svc: unknown;

    constructor(private readonly db: DbService, moduleRef: ModuleRef) {
      this.svc = moduleRef.get(spec.service, { strict: false });
    }

    private async page(ctx: Ctx, query: Row, status: string, dropdown: boolean) {
      const q = oldListQuery(query);
      const extra = spec.extra ? await spec.extra(ctx, query) : {};
      const asked = dropdown ? { page: query.page ?? 1, limit: query.limit ?? DROPDOWN_MAX } : query;
      const got = await collectPages<Row>(asked, (page, limit) => spec.list(this.svc, ctx, { ...extra, q: q.search || undefined, status, page: String(page), limit: String(limit) }));
      const rows = spec.rows ? await spec.rows(ctx, got.data, dropdown) : got.data;
      return { ...got, data: rows.map((r) => spec.shape(r, dropdown)) };
    }

    /**
     * The list. The current app's Active tab shows active rows only (a Cancel takes a row off it), its Deleted tab the
     * others (S4's rule). The app shell's preload with the pick right only: the active rows, their pick fields
     */
    @Get()
    @RequirePermission([`${spec.right}_read`, `${spec.right}_pick`])
    async list(@Auth() who: Principal, @Query() query: Row) {
      const ask = pickerList(who, `${spec.right}_read`, query);
      const status = platformListStatus(ask.query.status);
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
      const doc = await readAs(this.db, who, async (ctx) => spec.shape(await spec.get(this.svc, ctx, await platformId(ctx.tx, spec.table, id, `${spec.one} not found`)), false));
      return oldOk(`${spec.one} fetched successfully`, mongoIds(doc));
    }

    @Post()
    @RequirePermission(`${spec.right}_create`)
    async create(@Auth() who: Principal, @Body() body: Row) {
      const doc = await runAs(this.db, who, async (ctx) => {
        const made = await spec.create(this.svc, ctx, body || {});
        // The current create always saves an active record, whatever status is sent
        return spec.shape(await spec.get(this.svc, ctx, made.id), false);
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
        if (fieldsOf(b).length) await spec.update(this.svc, ctx, uuid, b, reason);
        const status = statusSent(b);
        if (status !== undefined && Number((await spec.get(this.svc, ctx, uuid)).status) !== status) {
          // The current screens deactivate without a reason: the change document says where it was done
          await spec.setStatus(this.svc, ctx, uuid, status, reason ?? (status === 0 ? DEACTIVATED : undefined));
        }
        return spec.shape(await spec.get(this.svc, ctx, uuid), false);
      });
      return oldOk(statusSent(b) === 0 && !fieldsOf(b).length ? `${spec.one} deleted successfully` : `${spec.one} updated successfully`, mongoIds(doc));
    }
  }
  Object.defineProperty(CompatMasterController, 'name', { value: `Compat${spec.many.replace(/[^A-Za-z]/g, '')}Controller` });
  return CompatMasterController;
};

/** Ids the screens send for one table, read as the platform's (none: undefined; an unknown one: the current 404) */
const idsFor = async (ctx: Ctx, table: WithId, values: unknown[], notFound: string) => platformIds(ctx.tx, table, values.filter((v) => v !== null && v !== undefined && v !== ''), notFound);

const PAPER_TYPE: MasterSpec = {
  path: 'paper-type', right: 'paperType', one: 'Paper type', many: 'Paper types', table: paperTypes, service: PaperTypesService,
  pick: ['name', 'code', 'allowsBinding', 'uncoated'],
  list: (s, ctx, q) => s.list(ctx, q), get: (s, ctx, id) => s.get(ctx, id),
  create: (s, ctx, b) => s.create(ctx, paperTypeInput(b)),
  update: (s, ctx, id, b, reason) => s.update(ctx, id, { ...paperTypeInput(b), reason }),
  setStatus: (s, ctx, id, st, reason) => s.setStatus(ctx, id, st, reason),
  shape: (r) => oldPaperType(r),
};

const categoryInput = async (ctx: Ctx, b: Row) => ({
  ...(b.name !== undefined ? { name: b.name as string } : {}),
  ...(b.code !== undefined && withoutPrefix('PARC-', b.code) ? { code: withoutPrefix('PARC-', b.code) } : {}),
  ...(b.sizeDimensions !== undefined ? { sizeDimensions: Number(b.sizeDimensions) } : {}),
  ...(b.processForm !== undefined ? { processForm: String(b.processForm) } : {}),
  ...(b.allowedPaperTypes !== undefined ? { paperTypeIds: await idsFor(ctx, paperTypes, idsIn(b.allowedPaperTypes), 'Paper type not found') } : {}),
});
const CATEGORY: MasterSpec = {
  path: 'category', right: 'category', one: 'Category', many: 'Categories', table: categories, service: CategoriesService,
  pick: ['name', 'code', 'allowedPaperTypes', 'sizeDimensions', 'processForm'],
  list: (s, ctx, q) => s.list(ctx, q),
  // The list rows name their paper types by id: each category read for its paper types (the screens' pages are small)
  rows: async (ctx, rows) => rows,
  get: (s, ctx, id) => s.get(ctx, id),
  create: async (s, ctx, b) => s.create(ctx, await categoryInput(ctx, b)),
  update: async (s, ctx, id, b, reason) => s.update(ctx, id, { ...(await categoryInput(ctx, b)), reason }),
  setStatus: (s, ctx, id, st, reason) => s.setStatus(ctx, id, st, reason),
  shape: (r, dropdown) => oldCategory(r, { populated: !dropdown }),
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

/** What an option's form sends beyond its name: a coating's plate, a lamination's role, the categories it is for */
const optionExtras = async (ctx: Ctx, kind: string, b: Row) => ({
  ...(kind === 'coating' && b.needsPlate !== undefined ? { needsPlate: b.needsPlate === true || b.needsPlate === 'true' } : {}),
  ...(b.role !== undefined ? { role: (b.role as string | null) || null } : {}),
  ...(b.categoryIds !== undefined ? { categoryIds: await idsFor(ctx, categories, idsIn(b.categoryIds), 'Category not found') } : {}),
});
const option = (kind: ProcessOptionKind, one: string, many: string, path: string = kind): MasterSpec => ({
  path, right: kind, one, many, table: processOptions, service: ProcessOptionsService,
  // The order form's preload (pick right only): what it offers each option for, and a lamination's role
  pick: ['name', 'role', 'categoryIds', 'needsPlate'],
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
  const list = await ctx.tx.select().from(clientAddresses).where(inArray(clientAddresses.clientId, rows.map((r) => r.id as string)));
  return rows.map((r) => ({ ...r, addresses: list.filter((a) => a.clientId === r.id).sort((a, b) => a.position - b.position) }));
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
      units.push(ref ? await platformId(ctx.tx, clientAddresses, ref).catch(() => null) : null);
    }
    const doc = before ? { ...oldClient(before as unknown as Row), ...b } : b;
    input.addresses = addressesIn(doc, { office, factory: factories[0]?.id ?? null, units });
  }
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
  update: async (s, ctx, id, b) => s.update(ctx, id, await productBody(ctx, b, false)),
  setStatus: (s, ctx, id, st, reason) => s.setStatus(ctx, id, st, reason),
  shape: (r, dropdown) => oldProduct(r, { populated: !dropdown }),
};

const MACHINE: MasterSpec = {
  path: 'machine', right: 'machine', one: 'Machine', many: 'Machines', table: machines, service: MachinesService,
  // Its processes and place: a form choosing a press (a plate's printing machine) offers those that do it
  pick: ['machineName', 'machineIdentifier', 'operationKinds', 'placeKind'],
  list: (s, ctx, q) => s.list(ctx, q), get: (s, ctx, id) => s.get(ctx, id),
  // A press at a job worker is chosen on the Job Sheet too; the others list real machines only
  extra: async (_ctx, query) => (query.withOutside ? {} : { realOnly: true }),
  create: async (s, ctx, b) => s.create(ctx, { ...machineInput(b), ...(await machineDepartment(ctx, b)) }),
  update: async (s, ctx, id, b, reason) => s.update(ctx, id, { ...machineInput(b), ...(await machineDepartment(ctx, b)), reason }),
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
    update: async (s, ctx, id, b) => s.update(ctx, id, await toolBody(ctx, kind, b)),
    setStatus: (s, ctx, id, st, reason) => s.setStatus(ctx, id, st, reason),
    shape: (r) => oldTool(r),
  };
};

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
  ) {}

  // The Process Master's routes: compat-process-master.controller.ts (owner 2026-11-19: one Process Master)

  @Get('category/all')
  @RequirePermission('category_read')
  async allCategories(@Auth() who: Principal, @Query() query: Row) {
    const status = platformListStatus(query.status) ?? '0';
    const page = await readAs(this.db, who, (ctx) => collectPages<Row>({ page: 1, limit: query.limit ?? DROPDOWN_MAX }, (p, limit) => this.categoriesSvc.list(ctx, { status, page: String(p), limit: String(limit) }) as Promise<OldPage<Row>>));
    return oldOk('Categories fetched successfully', mongoIds(page.data.map((c) => oldCategory(c))));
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
      const got = await collectPages<Row>({ page: all ? 1 : query.page, limit: all ? 100000 : query.limit }, (p, limit) => this.productsSvc.rateHistory(ctx, { productId, page: String(p), limit: String(limit) }) as unknown as Promise<OldPage<Row>>);
      const userIds = [...new Set(got.data.map((h) => h.userId).filter((v): v is string => typeof v === 'string'))];
      const names = userIds.length ? new Map((await ctx.tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds))).map((u) => [u.id, u.name])) : new Map<string, string>();
      return { ...got, data: got.data.map((h) => oldHistoryRow(h, names.get(h.userId as string) ?? null)) };
    });
    return oldOk('Product rate and GSM history fetched successfully', mongoIds(page));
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
