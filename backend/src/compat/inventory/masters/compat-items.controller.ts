import { ITEM_PICKERS, pickedItems, pickerList } from './pick';
import { Body, Get, Param, Post, Put, Query } from '@nestjs/common';
import type { Principal } from '../../../core/authz/authz';
import type { Ctx } from '../../../db/db.service';
import { DbService } from '../../../db/db.service';
import { items } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import type { ItemInput } from '../../../modules/masters/items.service';
import { ItemsService } from '../../../modules/masters/items.service';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { idIn, PersonRef, read, run } from '../shared';
import { itemDropdown, itemPage } from './master-pages';
import { itemRecords } from './masters-reader';
import { inkInput, ItemRecord, oldInk, oldPaper, paperInput, statusChange } from './old-masters';

type Body = Record<string, unknown>;

/** One current-app master on the platform's item master: its item type, mapping and words */
interface ItemKind {
  type: 'paper' | 'ink';
  out: (r: ItemRecord, createdBy: PersonRef | null) => Record<string, unknown>;
  input: (body: Body, beforeAttributes?: Record<string, unknown>) => ItemInput;
  notFound: string;
}

const PAPER: ItemKind = { type: 'paper', out: oldPaper, input: paperInput, notFound: 'Paper not found' };
const INK: ItemKind = { type: 'ink', out: oldInk, input: inkInput, notFound: 'InkAndChemical not found' };

/**
 * What the Paper and Ink & Chemical routes share (no rule here: the item master's own checks decide): the item of
 * that type by an id the screens send (the current app's 404 for another type's item), its answer, create and the
 * PUT (fields over the item's, its details merged over the stored ones; a status: deactivate / reactivate, as the
 * supplier's)
 */
class ItemRoutes {
  constructor(private readonly db: DbService, private readonly items: ItemsService, private readonly kind: ItemKind) {}

  private async itemOf(ctx: Ctx, rawId: unknown) {
    const id = await idIn(ctx.tx, items, rawId, this.kind.notFound);
    const item = await this.items.get(ctx, id);
    if (item.itemType !== this.kind.type) throw new CompatError(404, this.kind.notFound);
    return item;
  }

  private async answer(ctx: Ctx, id: string) {
    const [x] = await itemRecords(ctx, [id]);
    return this.kind.out(x.record, x.createdBy);
  }

  list = (who: Principal, query: Body) => read(this.db, who, (ctx) => itemPage(ctx, this.items, query, this.kind.type, this.kind.out));
  dropdown = (who: Principal, query: Body) => read(this.db, who, (ctx) => itemDropdown(ctx, this.items, query, this.kind.type, this.kind.out));
  get = (who: Principal, rawId: string) => read(this.db, who, async (ctx) => this.answer(ctx, (await this.itemOf(ctx, rawId)).id));
  create = (who: Principal, body: Body) => run(this.db, who, async (ctx) => this.answer(ctx, (await this.items.create(ctx, this.kind.input(body || {}))).id));
  update = (who: Principal, rawId: string, body: Body) => run(this.db, who, async (ctx) => {
    const before = await this.itemOf(ctx, rawId);
    const input = this.kind.input(body || {}, before.attributes);
    if (Object.keys(input).length) await this.items.update(ctx, before.id, input);
    const change = statusChange(body || {});
    if (change && change.to !== before.status) await this.items.setStatus(ctx, before.id, change.to, change.reason ?? undefined);
    return this.answer(ctx, before.id);
  });
}

/**
 * The Paper master as the current app's /admin/paper routes (main:backend/modules/master/routes/paper.routes.js): the
 * platform's items of type paper (named from quality, GSM and mill). Rights: the platform's item_read / item_create /
 * item_update (rights-map.ts: paper_* → item_*); the current list and /dropdown were open to any signed-in user.
 */
@CompatController('paper')
export class CompatPaperController {
  private readonly routes: ItemRoutes;
  constructor(db: DbService, itemsService: ItemsService) { this.routes = new ItemRoutes(db, itemsService, PAPER); }

  /** The list; the app shell's preload with item_pick only: the active papers' names and codes (pickerList) */
  @Get()
  @RequirePermission(ITEM_PICKERS)
  async list(@Auth() who: Principal, @Query() query: Body) {
    const ask = pickerList(who, 'item_read', query);
    const page = await this.routes.list(who, ask.query);
    return oldOk('Papers fetched successfully', ask.full ? page : { ...page, data: pickedItems(who, page.data) });
  }

  @Get('dropdown')
  @RequirePermission(ITEM_PICKERS)
  async dropdown(@Auth() who: Principal, @Query() query: Body) { return oldOk('Papers fetched for dropdown', pickedItems(who, await this.routes.dropdown(who, query))); }

  @Post()
  @RequirePermission('item_create')
  async create(@Auth() who: Principal, @Body() body: Body) { return oldOk('Paper created successfully', await this.routes.create(who, body)); }

  @Get(':id')
  @RequirePermission('item_read')
  async get(@Auth() who: Principal, @Param('id') id: string) { return oldOk('Paper fetched successfully', await this.routes.get(who, id)); }

  @Put(':id')
  @RequirePermission('item_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) { return oldOk('Paper updated successfully', await this.routes.update(who, id, body)); }
}

/**
 * The Ink & Chemical master as the current app's /admin/ink-and-chemical routes: the platform's items of type ink
 * (the item code is the platform's item code: given on create, can't change). Rights: item_read / item_create /
 * item_update (rights-map.ts: inkAndChemical_* → item_*). Not kept: the ink's supplier, estimated rate, product group
 * and other stock code (answered null).
 */
@CompatController('ink-and-chemical')
export class CompatInkController {
  private readonly routes: ItemRoutes;
  constructor(db: DbService, itemsService: ItemsService) { this.routes = new ItemRoutes(db, itemsService, INK); }

  /** The list; the app shell's preload with item_pick only: the active inks' and chemicals' names and codes (pickerList) */
  @Get()
  @RequirePermission(ITEM_PICKERS)
  async list(@Auth() who: Principal, @Query() query: Body) {
    const ask = pickerList(who, 'item_read', query);
    const page = await this.routes.list(who, ask.query);
    return oldOk('Ink and chemicals fetched successfully', ask.full ? page : { ...page, data: pickedItems(who, page.data) });
  }

  @Get('dropdown')
  @RequirePermission(ITEM_PICKERS)
  async dropdown(@Auth() who: Principal, @Query() query: Body) { return oldOk('Inks and chemicals fetched for dropdown', pickedItems(who, await this.routes.dropdown(who, query))); }

  @Post()
  @RequirePermission('item_create')
  async create(@Auth() who: Principal, @Body() body: Body) { return oldOk('Ink and chemical created successfully', await this.routes.create(who, body)); }

  @Get(':id')
  @RequirePermission('item_read')
  async get(@Auth() who: Principal, @Param('id') id: string) { return oldOk('Ink and chemical fetched successfully', await this.routes.get(who, id)); }

  @Put(':id')
  @RequirePermission('item_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) { return oldOk('Ink and chemical updated successfully', await this.routes.update(who, id, body)); }
}
