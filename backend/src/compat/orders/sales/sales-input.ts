import { eq } from 'drizzle-orm';
import type { Ctx } from '../../../db/db.service';
import { clients, companies, items, orderBatches, orderModes, paperTypes, plants, processOptions, products } from '../../../db/schema';
import type { PrintSide } from '../../../db/schema/sales';
import type { CategoriesService } from '../../../modules/masters/categories.service';
import type { ClientsService } from '../../../modules/masters/clients.service';
import type { ItemsService } from '../../../modules/masters/items.service';
import type { OrderModesService } from '../../../modules/masters/order-modes.service';
import type { PaperTypesService } from '../../../modules/masters/paper-types.service';
import type { ProcessOptionsService } from '../../../modules/masters/process-options.service';
import type { ProductsService } from '../../../modules/masters/products.service';
import type { UsersService } from '../../../modules/users/users.service';
import type { BatchInput, PrintSideInput } from '../../../modules/sales/domain/order-rules';
import type { OrderInput } from '../../../modules/sales/orders.service';
import type { SobInput } from '../../../modules/sales/sob.service';
import { LEGACY_ID, platformId, platformIds, UUID } from '../../compat-ids';
import { CompatError } from '../../compat-http';
import { emptyMasters, Masters, PlatformOrder, PlatformSob } from './sales-shapes';

/**
 * The current screens' Order Received and SOB bodies as the platform's inputs (OrderInput, SobInput): its field names,
 * its references (legacy ids, or names where the current app keeps names: laminations, binding, pesting, a paper type
 * typed) read back to the platform's ids, its yes / no words as booleans. Only what is sent is passed on (an edit
 * changes what it names). Lookups only: every rule stays the platform's.
 */

export interface SalesMasters {
  clients: ClientsService;
  products: ProductsService;
  categories: CategoriesService;
  paperTypes: PaperTypesService;
  orderModes: OrderModesService;
  options: ProcessOptionsService;
  items: ItemsService;
  users: UsersService;
}

type Body = Record<string, unknown>;

/** A reference as sent: an id, or a populated object with its _id */
export const refOf = (v: unknown): unknown => (v && typeof v === 'object' && !Array.isArray(v) ? ((v as Body)._id ?? (v as Body).id) : v);
const given = (body: Body, key: string) => body[key] !== undefined;
const blank = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && !v.trim());
const text = (v: unknown): string | null => (blank(v) ? null : String(v).trim());
const yes = (v: unknown) => v === true || (typeof v === 'string' && ['yes', 'true', '1'].includes(v.trim().toLowerCase()));
/** The current app's "no" values of a finishing field ('', 'no', 'na', '-') */
const anyValue = (v: unknown) => !blank(v) && v !== false && !['no', 'na', '-', 'false', '0'].includes(String(v).trim().toLowerCase());

const numberOf = (v: unknown, what: string): number | undefined => {
  if (blank(v)) return undefined;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/,/g, ''));
  if (!Number.isFinite(n)) throw new CompatError(400, `${what} must be a number`);
  return n;
};

/** The company's time zone of a plant (the day a date sent as an instant falls on) */
export const timeZoneOf = async (ctx: Ctx, plantId: string): Promise<string> => {
  const [row] = await ctx.tx.select({ tz: companies.timeZone }).from(plants).innerJoin(companies, eq(companies.id, plants.companyId)).where(eq(plants.id, plantId)).limit(1);
  return row?.tz ?? 'Asia/Kolkata';
};

/**
 * A date as the screens send it (an instant '2026-10-31T06:30:00.000Z', a day '2026-10-31', or the batch months
 * 'MM/YYYY') as the platform's: the day in the company's time zone; a month as it is (the platform reads it)
 */
export const dayOf = (v: unknown, timeZone: string): string | null => {
  if (blank(v)) return null;
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s) || /^\d{1,2}\/\d{4}$/.test(s)) return s;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s;
  return d.toLocaleDateString('en-CA', { timeZone });
};

/** A paper type sent by id or, as the current app accepts, by its name (an unknown name: none, as there) */
const paperTypeOf = async (ctx: Ctx, m: SalesMasters, v: unknown): Promise<string | null> => {
  const raw = refOf(v);
  if (blank(raw)) return null;
  const s = String(raw).trim();
  if (LEGACY_ID.test(s) || UUID.test(s)) return platformId(ctx.tx, paperTypes, s, 'Paper type not found');
  const page = await m.paperTypes.list(ctx, { q: s, status: 'all', limit: '200' });
  return page.data.find((p) => p.name.trim().toLowerCase() === s.toLowerCase())?.id ?? null;
};

/** The order's batches as the platform's: the current app's batchName / qty, months as sent; a batch's own id kept */
export const batchesOf = async (ctx: Ctx, list: unknown, timeZone: string): Promise<BatchInput[]> => {
  if (!Array.isArray(list)) return [];
  const out: BatchInput[] = [];
  for (const raw of list) {
    const b = (raw ?? {}) as Body;
    let id: string | null = null;
    const ref = refOf(b._id);
    if (!blank(ref)) id = await platformId(ctx.tx, orderBatches, ref, 'Batch not found').catch(() => null);
    out.push({
      id, name: typeof b.batchName === 'string' ? b.batchName : typeof b.name === 'string' ? b.name : undefined,
      quantity: numberOf(b.qty ?? b.quantity, 'A batch quantity'), mfgDate: dayOf(b.mfgDate, timeZone), expDate: dayOf(b.expDate, timeZone),
      duration: blank(b.duration) ? null : String(b.duration),
    });
  }
  return out;
};

/**
 * Where it is delivered (deliveryAt / deliveryAtAddress) as the platform keeps it: office / factory → one of the
 * client's addresses (a factory by its address text, else the first), consignee → the consignee fields, other (an
 * address typed) → the consignee address without a name. A client without such an address: refused, so nothing typed
 * is lost
 */
const deliveryOf = async (ctx: Ctx, m: SalesMasters, body: Body, clientId: string | null | undefined): Promise<Partial<OrderInput>> => {
  const at = text(body.deliveryAt)?.toLowerCase();
  const typed = text(body.deliveryAtAddress);
  const consignee = {
    consigneeName: text(body.consigneeName), consigneeAddress: text(body.consigneeAddress) ?? typed, consigneeGstin: text(body.consigneeGst ?? body.consigneeGstin),
  };
  if (!at) {
    // Only the consignee fields sent (no deliveryAt): passed as they are
    const out: Partial<OrderInput> = {};
    if (given(body, 'consigneeName')) out.consigneeName = consignee.consigneeName;
    if (given(body, 'consigneeAddress')) out.consigneeAddress = text(body.consigneeAddress);
    if (given(body, 'consigneeGst') || given(body, 'consigneeGstin')) out.consigneeGstin = consignee.consigneeGstin;
    return out;
  }
  if (at === 'consignee') return { deliveryClientId: null, deliveryAddressId: null, ...consignee };
  if (at === 'other') return { deliveryClientId: null, deliveryAddressId: null, consigneeName: null, consigneeAddress: typed, consigneeGstin: null };
  if (at !== 'office' && at !== 'factory') throw new CompatError(400, 'Delivery At is office, factory, consignee or other');
  if (!clientId) throw new CompatError(400, 'Client is required');
  const client = await m.clients.get(ctx, clientId);
  const ofKind = client.addresses.filter((a) => a.kind === at);
  const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  const chosen = ofKind.find((a) => norm(a.address) === norm(typed) || (typed && norm(typed).startsWith(norm(a.address)))) ?? ofKind[0];
  if (!chosen) throw new CompatError(400, `${client.name} has no ${at} address: add it on the client first`);
  return { deliveryClientId: clientId, deliveryAddressId: chosen.id, consigneeName: null, consigneeAddress: null, consigneeGstin: null };
};

/** The reason an edit gives (the current app's editReasons / _editReasons / reasonForEdit / editReason / reason) */
export const reasonOf = (body: Body): string | undefined => {
  for (const k of ['reason', 'editReasons', '_editReasons', 'reasonForEdit', 'editReason', 'cancelReason']) {
    const v = body[k];
    if (Array.isArray(v) && v.length) return v.map(String).join(', ');
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return undefined;
};

/**
 * An Order Received body as the platform's OrderInput (`before`: the order edited). The product: `products` (one order
 * per product on create) or `product`. The category is the product's own on the platform (not taken from the body).
 */
export const orderInputOf = async (ctx: Ctx, m: SalesMasters, body: Body, timeZone: string, before?: PlatformOrder): Promise<OrderInput> => {
  const input: OrderInput = {};
  if (given(body, 'date') || given(body, 'orderDate')) input.orderDate = dayOf(body.date ?? body.orderDate, timeZone) ?? undefined;
  if (!blank(refOf(body.orderMode))) input.orderModeId = await platformId(ctx.tx, orderModes, refOf(body.orderMode), 'Order mode not found');
  if (given(body, 'poNo')) input.poNo = text(body.poNo);
  if (given(body, 'poDate')) input.poDate = dayOf(body.poDate, timeZone);
  if (!blank(refOf(body.client))) input.clientId = await platformId(ctx.tx, clients, refOf(body.client), 'Client not found');
  const productRefs = (Array.isArray(body.products) && body.products.length ? body.products : blank(refOf(body.product)) ? [] : [body.product]).map(refOf).filter((v) => !blank(v));
  if (productRefs.length) {
    const ids = await platformIds(ctx.tx, products, productRefs, 'One or more products not found');
    if (before) {
      if (ids.length > 1) throw new CompatError(400, 'An order is for one product: take a new order for another');
      input.productId = ids[0];
    } else if (ids.length > 1) input.productIds = ids;
    else input.productId = ids[0];
  }
  if (given(body, 'paperType')) input.paperTypeId = await paperTypeOf(ctx, m, body.paperType);
  const gsm = numberOf(body.gsm, 'GSM');
  if (gsm !== undefined) input.gsm = gsm;
  if (given(body, 'rate')) input.rate = blank(body.rate) ? null : numberOf(body.rate, 'Rate') ?? null;
  if (!blank(body.rateChangeReason)) input.rateChangeReason = String(body.rateChangeReason);
  if (body.confirmDuplicate === true || body.confirmDuplicate === 'true') input.confirmDuplicate = true;
  if (!blank(body.gsmChangeReason)) input.gsmChangeReason = String(body.gsmChangeReason);
  if (given(body, 'isBatchRequired')) input.batchRequired = yes(body.isBatchRequired);
  if (!blank(body.batchCreationMode)) input.batchMode = String(body.batchCreationMode);
  const batchRequired = input.batchRequired ?? before?.batchRequired ?? false;
  if (given(body, 'batches')) input.batches = batchRequired ? await batchesOf(ctx, body.batches, timeZone) : [];
  // With batches the order's quantity is their sum (the current app recomputes it too)
  const quantity = numberOf(body.totalQuantity ?? body.quantity, 'Total quantity');
  if (quantity !== undefined && !(batchRequired && input.batches?.length)) input.quantity = quantity;
  Object.assign(input, await deliveryOf(ctx, m, body, input.clientId ?? before?.clientId));
  if (!blank(body.artWork)) input.artworkKind = String(body.artWork).trim().toLowerCase();
  if (given(body, 'artWorkNumber')) input.artworkNumber = text(body.artWorkNumber);
  const etc = numberOf(body.etc, 'ETC');
  if (etc !== undefined) input.etcDays = etc;
  if (given(body, 'extraNotes')) input.extraNotes = text(body.extraNotes);
  const reason = reasonOf(body);
  if (reason) input.reason = reason;
  return input;
};

/**
 * The names the SOB form offers (owner 2026-11-21: fixed on the form for now, the masters drive them later). One of
 * these that the tenant's master does not hold yet is created there when a booking first uses it, so ticking it never
 * stops at "add it to the master first"; any other name still must be in the master.
 */
const STANDARD_OPTIONS: Record<string, string[]> = {
  coating: ['Dripoff', 'Uv-Matte', 'Uv-GLOSS', 'Matt Aqvas', 'Gloss Aqvas'],
  lamination: ['Gloss', 'Gloss Thermal', 'Matte', 'Matte Thermal', 'Silver', 'Golden', 'Pearl', '3D Silver', '3D Transparent', 'Velvet'],
  pesting: ['Side', 'Bottom', 'Side+Bottom', 'Four Corner', 'Pocket Type'],
  binding: ['Spiral Binding', 'Wire-O Binding', 'Hard Board Binding', 'Tin Patti Binding', 'Back to Back', 'Center Pin', 'Side Pin', 'Stiching'],
};

/** The current app's process options are kept by name (laminations, binding, pesting): its option of that kind */
const optionByName = async (ctx: Ctx, kind: string, name: string): Promise<string> => {
  const rows = await ctx.tx.select({ id: processOptions.id, name: processOptions.name }).from(processOptions).where(eq(processOptions.kind, kind));
  const found = rows.find((r) => r.name.trim().toLowerCase() === name.trim().toLowerCase());
  if (found) return found.id;
  const standard = (STANDARD_OPTIONS[kind] ?? []).find((n) => n.toLowerCase() === name.trim().toLowerCase());
  if (!standard) throw new CompatError(400, `${kind.charAt(0).toUpperCase()}${kind.slice(1)} ${name} not found: add it to the ${kind} master first`);
  const [row] = await ctx.tx.insert(processOptions)
    .values({ tenantId: ctx.tenantId, kind, name: standard, needsPlate: kind === 'coating' && /drip\s*off/i.test(standard), createdBy: ctx.userId })
    .returning({ id: processOptions.id });
  return row.id;
};

const optionIds = async (ctx: Ctx, kind: string, list: unknown): Promise<string[]> => {
  const names = (Array.isArray(list) ? list : blank(list) ? [] : [list]).map((v) => (typeof v === 'object' && v ? ((v as Body).name ?? refOf(v)) : v)).filter((v) => !blank(v)).map(String);
  const out: string[] = [];
  for (const n of names) out.push(LEGACY_ID.test(n) || UUID.test(n) ? await platformId(ctx.tx, processOptions, n, `${kind} not found`) : await optionByName(ctx, kind, n));
  return [...new Set(out)];
};

/** One side's printing as sent (printingFrontSide, frontCoating, frontLamination, foilsFrontSide …), over the side as it is */
const sideOf = async (ctx: Ctx, body: Body, side: 'Front' | 'Back', current: PrintSide): Promise<PrintSideInput | undefined> => {
  const lower = side.toLowerCase();
  const keys = [`printing${side}Side`, `${lower}Coating`, `${lower}Lamination`, `foils${side}Side`, `foils${side}SideDetails`, `spotUv${side}Side`, `${lower}Pages`];
  if (!keys.some((k) => given(body, k))) return undefined;
  const out: PrintSideInput = {
    colors: { ...current.colors }, pantoneInkIds: [...current.pantoneInkIds], coatingIds: [...current.coatingIds], laminationIds: [...current.laminationIds],
    foils: current.foils, foilsDetails: [...current.foilsDetails], spotUv: current.spotUv, pages: current.pages,
  };
  const printing = body[`printing${side}Side`] as Body | undefined;
  if (printing && typeof printing === 'object') {
    if (printing.colors && typeof printing.colors === 'object') {
      const c = printing.colors as Body;
      out.colors = { c: c.c === true, m: c.m === true, y: c.y === true, k: c.k === true, pantone: c.pantone === true };
    }
    if (printing.pantoneInkCodes !== undefined) {
      out.pantoneInkIds = await platformIds(ctx.tx, items, (Array.isArray(printing.pantoneInkCodes) ? printing.pantoneInkCodes : []).map(refOf).filter((v) => !blank(v)), 'Ink not found');
    }
  }
  if (given(body, `${lower}Coating`)) out.coatingIds = await optionIds(ctx, 'coating', body[`${lower}Coating`]);
  if (given(body, `${lower}Lamination`)) out.laminationIds = await optionIds(ctx, 'lamination', body[`${lower}Lamination`]);
  if (given(body, `foils${side}SideDetails`)) out.foilsDetails = (Array.isArray(body[`foils${side}SideDetails`]) ? body[`foils${side}SideDetails`] as unknown[] : [body[`foils${side}SideDetails`]]).filter((v) => !blank(v)).map(String);
  if (given(body, `foils${side}Side`)) out.foils = yes(body[`foils${side}Side`]);
  if (out.foils === false) out.foilsDetails = [];
  if (given(body, `spotUv${side}Side`)) out.spotUv = yes(body[`spotUv${side}Side`]);
  if (given(body, `${lower}Pages`)) out.pages = text(body[`${lower}Pages`]);
  return out;
};

const prints = (s: PrintSideInput | PrintSide) => Object.values(s.colors ?? {}).some(Boolean);

/** The rate an SOB's form sends (it is its order's): undefined when it sends none */
export const sobRateOf = (body: Body): number | undefined => (blank(body.rate) ? undefined : numberOf(body.rate, 'Rate'));

/**
 * An SOB body as the platform's SobInput (over the SOB as it is). The order's figures sent with it (rate, GSM, total
 * quantity, artwork number) are the order's on the platform: the same values pass, another one is refused with where
 * to change it. Without processSide, an SOB that has none takes the sides that print (the current app's form always
 * says it; its API callers may not).
 */
export const sobInputOf = async (ctx: Ctx, body: Body, sob: PlatformSob): Promise<SobInput> => {
  const o = sob.order;
  const orderOwns: [string, unknown, unknown][] = [
    ['rate', numberOf(body.rate, 'Rate'), o.rate], ['GSM', numberOf(body.gsm, 'GSM'), o.gsm], ['total quantity', numberOf(body.totalQuantity, 'Total quantity'), o.quantity],
  ];
  for (const [what, sent, has] of orderOwns) {
    if (sent !== undefined && has !== null && sent !== has) throw new CompatError(400, `The ${what} is ${o.number}'s: change it on the order${what === 'total quantity' ? ' (Update Quantity)' : ''}`);
  }
  if (!blank(body.artWorkNumber) && String(body.artWorkNumber).trim().toUpperCase() !== (o.artworkNumber ?? '').toUpperCase()) {
    throw new CompatError(400, `The artwork number is ${o.number}'s: change it on the order`);
  }
  const input: SobInput = {};
  if (given(body, 'sizeInMm')) input.sizeInMm = text(body.sizeInMm);
  if (given(body, 'boxStyle')) input.boxStyle = text(body.boxStyle);
  if (given(body, 'boardDirection')) input.boardDirection = text(body.boardDirection);
  if (given(body, 'processSide')) input.processSide = text(body.processSide);
  if (given(body, 'referenceId')) input.referenceId = text(body.referenceId);
  if (given(body, 'comment')) input.comment = text(body.comment);
  const front = await sideOf(ctx, body, 'Front', sob.front);
  const back = await sideOf(ctx, body, 'Back', sob.back);
  if (front) input.front = front;
  if (back) input.back = back;
  for (const f of ['dieCut', 'dieCutEmboss', 'cutting', 'folding', 'backToBackPesting', 'windowPesting'] as const) if (given(body, f)) input[f] = yes(body[f]);
  // Other processes: the factory's own process types ticked (their codes; owner 2026-11-17)
  if (given(body, 'otherOperations')) input.otherOperations = Array.isArray(body.otherOperations) ? body.otherOperations.map(String) : blank(body.otherOperations) ? [] : String(body.otherOperations).split(',').map((x) => x.trim()).filter(Boolean);
  // Emboss: the current app keeps its kinds ("Emboss, Deboss") or yes / no; the platform whether there is one
  if (given(body, 'emboss')) input.emboss = anyValue(body.emboss);
  if (given(body, 'binding')) {
    const names = blank(body.binding) || !anyValue(body.binding) ? [] : String(body.binding).split(',').map((s) => s.trim()).filter(Boolean);
    if (names.length > 1) throw new CompatError(400, 'An SOB has one binding on the platform: choose one');
    input.bindingId = names.length ? (await optionIds(ctx, 'binding', names))[0] : null;
  }
  if (given(body, 'pesting')) input.pestingId = anyValue(body.pesting) ? (await optionIds(ctx, 'pesting', [String(body.pesting)]))[0] : null;
  if (input.processSide === undefined && !sob.processSide) {
    const f = prints(front ?? sob.front);
    const b = prints(back ?? sob.back);
    if (f || b) input.processSide = f && b ? 'both' : f ? 'front' : 'back';
  }
  const reason = reasonOf(body);
  if (reason) input.reason = reason;
  return input;
};

/** Every master a page of orders / SOBs names, looked up once (an old reference that is gone stays an id) */
export const loadMasters = async (ctx: Ctx, m: SalesMasters, wanted: Record<keyof Masters, string[]>[]): Promise<Masters> => {
  const out = emptyMasters();
  const ids = (k: keyof Masters) => [...new Set(wanted.flatMap((w) => w[k]))];
  const each = async <T>(list: string[], get: (id: string) => Promise<T>, put: (id: string, v: T) => void) => {
    for (const id of list) {
      try { put(id, await get(id)); } catch { /* gone: the reference stays its id */ }
    }
  };
  await each(ids('clients'), (id) => m.clients.get(ctx, id), (id, c) => out.clients.set(id, { ...c, addresses: c.addresses.map((a) => ({ id: a.id, kind: a.kind, name: a.name, address: a.address })) }));
  await each(ids('products'), (id) => m.products.get(ctx, id), (id, p) => out.products.set(id, { id: p.id, code: p.code, name: p.name, rate: p.rate, gsm: p.gsm, size: p.size, categoryId: p.categoryId, artwork: p.artwork }));
  await each(ids('categories'), (id) => m.categories.get(ctx, id), (id, c) => out.categories.set(id, c));
  await each(ids('paperTypes'), (id) => m.paperTypes.get(ctx, id), (id, p) => out.paperTypes.set(id, p));
  await each(ids('orderModes'), (id) => m.orderModes.get(ctx, id), (id, o) => out.orderModes.set(id, o));
  await each(ids('users'), (id) => m.users.get(ctx, id), (id, u) => out.users.set(id, { id: u.id, name: u.name, userName: u.userName, email: u.email }));
  await each(ids('options'), (id) => m.options.get(ctx, id), (id, o) => out.options.set(id, o));
  await each(ids('inks'), (id) => m.items.get(ctx, id), (id, i) => out.inks.set(id, { id: i.id, code: i.code, name: i.name }));
  return out;
};
