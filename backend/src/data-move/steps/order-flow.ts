import { pushTo } from '../../common/collections';
import { artworks, jobCardRowBatches, jobCardRows, jobCards, jobSheetBatches, jobSheetPendingClosures, jobSheetRows, jobSheets, orderBatches, ordersReceived, salesOrderBookings } from '../../db/schema';
import type { JobCardProcess, JobCardRow } from '../../db/schema/production';
import type { PrintSide } from '../../db/schema/sales';
import { normaliseGstin } from '../../core/tax/gstin';
import { checkNvz, checkRevisions } from '../../modules/artwork/domain/artwork-rules';
import { emailOf } from '../../common/fields';
import { optionalText } from '../../common/fields';
import { checkRate } from '../../modules/masters/domain/products';
import { coloursOf, paperSheetsOf, positionsOf, sheetQuantityOf } from '../../modules/production/domain/production-rules';
import { BOX_STYLES, checkBatches, PROCESS_SIDES, printSideOf } from '../../modules/sales/domain/order-rules';
import { Doc, dateOf, localDay, refId, text } from '../core';
import { Move, Step } from '../context';
import { itemIndex, itemOf } from './items-suppliers';
import { machinesNamed } from './process-steps';
import { checked, clientAddressInputs, nameKey, placeName, processOptionByName } from './order-masters';

/**
 * The order flow (rules orderflow.*): orders received (with their batches), SOBs, ArtWorks, Job Sheets (rows and
 * batches) and Job Cards, each a business document with its old number, its status mapped to the platform's
 * lifecycle, who made it when, and the document flow the platform's services record (order → SOB booked_as, SOB →
 * ArtWork designed_as, ArtWork → Job Sheet planned_in, Job Sheet and each SOB → Job Card produced_as). A document
 * deleted (status 2) or cancelled (status 3) in the current app is cancelled here, with its reason. A status no map
 * covers, a reference to a record the current app doesn't have, or a value the platform's checks refuse stops the
 * move, naming the document.
 */

// ---------------------------------------------------------------------------------------------------------------
// Statuses and numbers (exported: the reconciliation reads them the same way)

interface FlowType { docType: string; label: string; field: string; numberField: string; emptyIs?: string; map: Record<string, string> }

export const FLOW: Record<string, FlowType> = {
  orderreceiveds: { docType: 'OR', label: 'Order', field: 'orderReceivedStatus', numberField: 'orderNo', map: { pending: 'pending', complete: 'complete' } },
  salesorderbookings: { docType: 'SOB', label: 'SOB', field: 'salesOrderBookingStatus', numberField: 'sobNo', map: { pending: 'pending', complete: 'complete' } },
  // 'complete' / 'completed': what the current app's Job Sheet counts as approved (its ArtWork approved by us)
  artworks: {
    docType: 'AW', label: 'ArtWork', field: 'artWorkStatus', numberField: 'artWorkNo', emptyIs: 'pending',
    map: { pending: 'pending', approval_pending: 'approval_pending', approved: 'approved', complete: 'approved', completed: 'approved', correction_required: 'correction_required', rejected: 'rejected', cancelled: 'cancelled' },
  },
  jobsheetpreparations: { docType: 'JS', label: 'Job Sheet', field: 'jobSheetStatus', numberField: 'jobCardNo', emptyIs: 'pending', map: { pending: 'pending', complete: 'complete', completed: 'complete' } },
  // stock_available / stock_shortfall: the current app's stock check on an open card (the platform shows it live)
  jobcardgenerates: { docType: 'JC', label: 'Job Card', field: 'jobCardStatus', numberField: '', emptyIs: 'pending', map: { pending: 'open', stock_available: 'open', stock_shortfall: 'open', complete: 'complete' } },
};

export type Mapped = { status: string; cancelReason: string | null; problem?: undefined } | { problem: string; status?: undefined; cancelReason?: undefined };

/**
 * A document's platform status (rule orderflow.status): deleted (2) or cancelled (3) → cancelled with its reason;
 * active (1) → its workflow status through the type's map; anything else has no rule
 */
export const flowStatus = (coll: string, d: Doc): Mapped => {
  const t = FLOW[coll];
  const reason = text(d.cancelReason);
  if (d.status === 2) return { status: 'cancelled', cancelReason: `Deleted in the current app${reason ? `: ${reason}` : ' (no reason given)'}` };
  if (d.status === 3) return { status: 'cancelled', cancelReason: reason ?? 'Cancelled in the current app (no reason given)' };
  if (d.status !== 1) return { problem: `status ${String(d.status)} is not 1 (active), 2 (deleted) or 3 (cancelled)` };
  const raw = text(d[t.field]) ?? t.emptyIs;
  const status = raw ? t.map[raw] : undefined;
  if (!status) return { problem: `${t.field} "${raw ?? ''}" has no ${t.label} status on the platform (known: ${Object.keys(t.map).join(', ')})` };
  return { status, cancelReason: status === 'cancelled' ? reason ?? 'Cancelled in the current app (no reason given)' : null };
};

const sourceStatus = (coll: string, d: Doc) => `status ${String(d.status)}, ${FLOW[coll].field} ${text(d[FLOW[coll].field]) ?? '(none)'}`;

/** A number as the platform takes a typed one: letters, digits, / _ . or -, up to 30 */
const NUMBER = /^[A-Za-z0-9][A-Za-z0-9/_.-]{0,29}$/;

const cache = new WeakMap<Move, Map<string, unknown>>();
const cached = <T>(m: Move, key: string, make: () => T): T => {
  let c = cache.get(m);
  if (!c) { c = new Map(); cache.set(m, c); }
  if (!c.has(key)) c.set(key, make());
  return c.get(key) as T;
};

/**
 * Job Card numbers (rule orderflow.jobcard_numbers): the current app has none of its own; a card is known by its Job
 * Sheet's Job Card No (JC-PAR-2). A sheet's card that is not cancelled keeps it; when every card of the sheet is
 * cancelled, the latest made keeps it; the others, oldest first, take it with /1, /2 …
 */
export const jobCardNumbers = (m: Move): { numbers: Map<string, string>; problems: string[]; oneOpen: string[] } => cached(m, 'jcNumbers', () => {
  const numbers = new Map<string, string>();
  const problems: string[] = [];
  const oneOpen: string[] = [];
  const bySheet = new Map<string, Doc[]>();
  for (const c of m.src.all('jobcardgenerates')) {
    const sheet = refId(c.jobCardNo) ?? '';
    pushTo(bySheet, sheet, c);
  }
  for (const [sheetId, cards] of bySheet) {
    const sheet = m.src.byId('jobsheetpreparations', sheetId);
    const base = sheet ? text(sheet.jobCardNo) : null;
    if (!base) { cards.forEach((c) => problems.push(`Job Card ${c._id}: its Job Sheet ${sheetId || '(none)'} ${sheet ? 'has no Job Card No' : 'is not in the current app'}`)); continue; }
    const sorted = [...cards].sort((a, b) => new Date(a.createdAt ?? 0).getTime() - new Date(b.createdAt ?? 0).getTime());
    const live = sorted.filter((c) => flowStatus('jobcardgenerates', c).status !== 'cancelled');
    if (live.length > 1) oneOpen.push(`Job Sheet ${base} (${sheetId}) has ${live.length} Job Cards that are not cancelled: ${live.map((c) => `${c._id} (${sourceStatus('jobcardgenerates', c)})`).join(', ')}; the platform keeps one per sheet: cancel the others in the current app first`);
    const keeper = live[0] ?? sorted[sorted.length - 1];
    let n = 0;
    for (const c of sorted) numbers.set(String(c._id), c === keeper ? base : `${base}/${(n += 1)}`);
  }
  return { numbers, problems, oneOpen };
});

/** A document's number on the platform (its old one; a Job Card's from its sheet) */
export const flowNumber = (m: Move, coll: string, d: Doc): string | null => (coll === 'jobcardgenerates' ? jobCardNumbers(m).numbers.get(String(d._id)) ?? null : text(d[FLOW[coll].numberField]));

/** Every document's number, checked: there, in the platform's shape, once per type (rule orderflow.numbers) */
const numberProblems = (m: Move, coll: string): Map<string, string> => cached(m, `numbers:${coll}`, () => {
  const out = new Map<string, string>();
  const seen = new Map<string, string>();
  for (const d of m.src.all(coll)) {
    const n = flowNumber(m, coll, d);
    if (coll === 'jobcardgenerates' && !n) continue;
    if (!n) { out.set(String(d._id), `no ${FLOW[coll].numberField}`); continue; }
    if (!NUMBER.test(n)) { out.set(String(d._id), `number "${n}" is not letters, digits, / _ . or - (up to 30)`); continue; }
    const other = seen.get(n);
    if (other) out.set(String(d._id), `number ${n} is also ${FLOW[coll].label} ${other}'s (deleted ones too: the platform keeps every number once)`);
    else seen.set(n, String(d._id));
  }
  return out;
});

const label = (m: Move, coll: string, d: Doc) => `${FLOW[coll].label} ${flowNumber(m, coll, d) ?? ''} (${d._id})`.replace('  ', ' ');

/** The flow's own record of a document: registry row, flow links, change document (b.doc), its status problems stopped */
const docOf = (m: Move, coll: string, d: Doc, at: string): { status: string; cancelReason: string | null } | null => {
  const s = flowStatus(coll, d);
  if (s.problem) { m.problems.stop('orderflow.status', `${at}: ${s.problem}`); return null; }
  const np = numberProblems(m, coll).get(String(d._id));
  if (np) { m.problems.stop('orderflow.numbers', `${at}: ${np}`); return null; }
  return { status: s.status as string, cancelReason: s.cancelReason ?? null };
};

/** A list of notes of one kind: how many, and the first ones (a factory's data has thousands of documents) */
const listed = (b: { note: (line: string) => void }, title: string, items: string[], max = 20) => {
  if (!items.length) return;
  b.note(`${title}: ${items.length}${items.length > max ? ` (the first ${max} listed)` : ''}`);
  items.slice(0, max).forEach((x) => b.note(`  - ${x}`));
};

/**
 * The machine a Job Sheet or Job Card names, linked when exactly one machine has that name or identifier (as the
 * process steps find theirs); the name stays as text either way, and one that matches none (or several) is said
 */
const linkedMachine = (m: Move, v: unknown, what: string, notes: string[]): string | null => {
  const name = text(v);
  if (!name) return null;
  const found = machinesNamed(m, name);
  if (found.length === 1) return m.id('machines', found[0]._id);
  notes.push(`${what}: "${name}" is ${found.length ? 'the name of several machines' : 'no machine of the Machine master'}`);
  return null;
};

const yes = (v: unknown, what: string): boolean => {
  if (v === true || v === false) return v;
  const s = String(v ?? '').trim().toLowerCase();
  if (['yes', 'true', '1'].includes(s)) return true;
  if (['no', 'false', '0', ''].includes(s)) return false;
  throw new Error(`${what} is "${String(v)}", not yes or no`);
};

const int = (v: unknown, what: string, min: number): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  if (!Number.isInteger(n) || n < min) throw new Error(`${what} is "${String(v ?? '')}", not a whole number of ${min} or more`);
  return n;
};

// ---------------------------------------------------------------------------------------------------------------
// The chain: a document's parents in the current app

export const sobOfArtwork = (m: Move, aw: Doc) => m.src.byId('salesorderbookings', aw.salesOrderBookingId);

/** The chain's children, indexed once per run: an order's SOBs, an SOB's ArtWorks, an ArtWork's sheets, a sheet's cards */
const children = (m: Move) => cached(m, 'children', () => {
  const add = (map: Map<string, Doc[]>, key: string | null, d: Doc) => { if (key) pushTo(map, key, d); };
  const sobs = new Map<string, Doc[]>(); const aws = new Map<string, Doc[]>(); const sheets = new Map<string, Doc[]>(); const cards = new Map<string, Doc[]>();
  for (const s of m.src.all('salesorderbookings')) add(sobs, refId(s.orderReceivedId), s);
  for (const a of m.src.all('artworks')) add(aws, refId(a.salesOrderBookingId), a);
  for (const sh of m.src.all('jobsheetpreparations')) for (const id of new Set(((sh.artWorkDetails ?? []) as Doc[]).map((r) => refId(r.artWorkId)))) add(sheets, id, sh);
  for (const c of m.src.all('jobcardgenerates')) add(cards, refId(c.jobCardNo), c);
  return { sobs, aws, sheets, cards };
});
export const orderOfSob = (m: Move, sob: Doc) => m.src.byId('orderreceiveds', sob.orderReceivedId);

/** An SOB's printing and finishing as the platform keeps them (rule orderflow.sob_process), worked out once */
export const sobProcess = (m: Move, sob: Doc): { values: Record<string, unknown> & { front: PrintSide; back: PrintSide }; problems: string[] } => cached(m, `sob:${sob._id}`, () => {
  const problems: string[] = [];
  const at = label(m, 'salesorderbookings', sob);
  const want = <T>(what: string, fn: () => T): T | undefined => { try { return fn(); } catch (e) { problems.push((e as Error).message); return undefined; } };
  const laminationId = (v: unknown): string | null => {
    const raw = refId(v);
    if (!raw) return null;
    if (m.src.byId('laminations', raw)) return m.id('laminations', raw);
    const byName = processOptionByName(m, 'lamination', raw);
    if (!byName) problems.push(`lamination "${raw}" is no Lamination master's id or name`);
    return byName;
  };
  const side = (s: 'front' | 'back') => {
    const F = s === 'front' ? 'Front' : 'Back';
    const printing = (sob[`printing${F}Side`] ?? {}) as Doc;
    const pantoneInkIds = ((printing.pantoneInkCodes ?? []) as unknown[]).map((id) => itemOf(m, { item: refId(id), itemModel: 'InkAndChemical' }, `${at}'s ${s} Pantone ink`)?.id).filter((x): x is string => !!x);
    const coatingIds = ((sob[`${s}Coating`] ?? []) as unknown[]).map((id) => m.ref('coatings', id, `${at}'s ${s} coating`)).filter((x): x is string => !!x);
    const laminationIds = ((sob[`${s}Lamination`] ?? []) as unknown[]).map(laminationId).filter((x): x is string => !!x);
    return want(`${s} side`, () => printSideOf({
      colors: printing.colors ?? {}, pantoneInkIds, coatingIds, laminationIds,
      foils: yes(sob[`foils${F}Side`], `foils${F}Side`), foilsDetails: sob[`foils${F}SideDetails`] ?? [], spotUv: yes(sob[`spotUv${F}Side`], `spotUv${F}Side`), pages: text(sob[`${s}Pages`]),
    }, s));
  };
  const front = side('front');
  const back = side('back');
  const option = (kind: 'binding' | 'pesting') => {
    const raw = text(sob[kind]);
    if (!raw || raw.toLowerCase() === 'no') return null;
    if (raw.includes(',')) { problems.push(`${kind} "${raw}" names several; the platform keeps one`); return null; }
    const id = processOptionByName(m, kind, raw);
    if (!id) problems.push(`${kind} "${raw}" is no ${kind === 'binding' ? 'Binding' : 'Pesting'} master's name (add it to that master in the current app)`);
    return id;
  };
  const flags = want('finishing', () => Object.fromEntries((['dieCut', 'emboss', 'dieCutEmboss', 'cutting', 'folding', 'backToBackPesting', 'windowPesting'] as const).map((f) => [f, yes(sob[f], f)])));
  const boxStyle = text(sob.boxStyle);
  if (boxStyle && !(BOX_STYLES as readonly string[]).includes(boxStyle)) problems.push(`box style "${boxStyle}" is not one of ${BOX_STYLES.join(', ')}`);
  const processSide = text(sob.processSide);
  if (processSide && !(PROCESS_SIDES as readonly string[]).includes(processSide)) problems.push(`process side "${processSide}" is not front, back or both`);
  const order = orderOfSob(m, sob);
  // The SOB's own extra notes (when other than its order's) go with its comment, labelled
  const ownNotes = text(sob.extraNotes) && text(sob.extraNotes) !== text(order?.extraNotes) ? `Extra notes: ${text(sob.extraNotes)}` : null;
  const comment = want('comment', () => optionalText([text(sob.comment), ownNotes].filter(Boolean).join('\n') || null, 'Comment', 2000));
  const values = {
    sizeInMm: want('size', () => optionalText(sob.sizeInMm, 'Size in mm', 50)) ?? null, boxStyle, processSide, referenceId: want('reference', () => optionalText(sob.referenceId, 'Reference', 50)) ?? null,
    front: front as PrintSide, back: back as PrintSide, ...(flags ?? {}), bindingId: option('binding'), pestingId: option('pesting'), comment: comment ?? null,
  };
  return { values, problems };
});

// ---------------------------------------------------------------------------------------------------------------
// Orders received

/** The order's figures the SOB also keeps: the same, or one of them empty (the order takes the SOB's) */
const sobFigures = (m: Move, o: Doc, sob: Doc | undefined, at: string): { rate: unknown } | null => {
  if (!sob) return { rate: o.rate };
  const differs: string[] = [];
  const cmp = (what: string, a: unknown, b: unknown) => {
    const empty = (v: unknown) => v === null || v === undefined || v === '';
    if (!empty(a) && !empty(b) && String(a).trim() !== String(b).trim()) differs.push(`${what} ${String(a)} on the order, ${String(b)} on ${sob.sobNo}`);
  };
  cmp('quantity', o.totalQuantity, sob.totalQuantity);
  cmp('GSM', o.gsm, sob.gsm);
  cmp('rate', o.rate, sob.rate);
  cmp('artwork number', o.artWorkNumber, sob.artWorkNumber);
  cmp('product', refId(o.product), refId(sob.product));
  cmp('client', refId(o.client), refId(sob.client));
  const batches = (list: Doc[]) => (list ?? []).map((b) => `${nameKey(b.batchName)}=${Number(b.qty)}`).sort().join(', ');
  if ((sob.batches ?? []).length && batches(o.batches) !== batches(sob.batches)) differs.push(`batches ${batches(o.batches) || 'none'} on the order, ${batches(sob.batches)} on ${sob.sobNo}`);
  if (differs.length) { m.problems.stop('orderflow.sob_figures', `${at}: its SOB keeps other figures (the platform keeps them once, on the order): ${differs.join('; ')}`); return null; }
  return { rate: o.rate ?? sob.rate };
};

/** The SOBs of an order (deleted ones too) */
const sobsOf = (m: Move, orderId: string) => children(m).sobs.get(orderId) ?? [];

/** Where the order goes (rule orderflow.delivery): the client's office or factory address it names, its text as kept */
const deliveryOf = (m: Move, o: Doc, at: string) => {
  const kind = text(o.deliveryAt);
  const where = text(o.deliveryAtAddress);
  const out = { deliveryClientId: null as string | null, deliveryAddressId: null as string | null, deliveryAddress: where, consigneeName: text(o.consigneeName), consigneeAddress: text(o.consigneeAddress), consigneeGstin: null as string | null };
  if (text(o.consigneeGst)) {
    try { out.consigneeGstin = normaliseGstin(String(o.consigneeGst)); } catch (e) { m.problems.stop('orderflow.delivery', `${at}: consignee GSTIN "${o.consigneeGst}": ${(e as Error).message}`); }
  }
  const client = m.src.byId('clients', o.client);
  if (!client || (kind !== 'office' && kind !== 'factory')) return out;
  out.deliveryClientId = m.id('clients', client._id);
  const addresses = clientAddressInputs(m, client);
  const flat = (a: Doc) => [a.address, a.city, a.state, a.pincode].filter(Boolean).join(', ').replace(/,\s*(\d{6})$/, ' - $1').trim();
  const found = kind === 'office' ? addresses.find((a) => a.kind === 'office')
    : addresses.find((a) => a.sourceKey === 'factory' && (!where || text(a.address) === where)) ?? addresses.find((a) => a.sourceKey.startsWith('unit:') && (text(a.address) === where || flat(a) === where));
  out.deliveryAddressId = found?.id ?? null;
  return out;
};

export const ordersStep: Step = {
  type: 'orders',
  label: 'Orders received and their batches',
  plan: (m: Move) => {
    const b = m.builder('orders', 'Orders received and their batches');
    const batchRows: Record<string, unknown>[] = [];
    const rateFromSob: string[] = [];
    let unplaced = 0;
    for (const o of m.src.all('orderreceiveds')) {
      b.read += 1;
      const at = label(m, 'orderreceiveds', o);
      const s = docOf(m, 'orderreceiveds', o, at);
      const id = m.id('orderreceiveds', o._id);
      const product = m.src.byId('products', o.product);
      const clientId = m.ref('clients', o.client, `${at}'s client`);
      const productId = m.ref('products', o.product, `${at}'s product`);
      const orderModeId = m.ref('ordermodes', o.orderMode, `${at}'s order mode`);
      const categoryId = m.ref('categories', o.category ?? product?.category, `${at}'s category`);
      const paperTypeId = refId(o.paperType) ? m.ref('papertypes', o.paperType, `${at}'s paper type`) : null;
      const others = [...new Set((o.products ?? []).map((x: unknown) => refId(x)))].filter((x) => x && x !== refId(o.product));
      if (others.length) { m.problems.stop('orderflow.products', `${at}: it lists other products too (${others.join(', ')}); the platform keeps one product per order`); continue; }
      const sob = sobsOf(m, String(o._id)).find((x) => x.status !== 2) ?? sobsOf(m, String(o._id))[0];
      const fig = sobFigures(m, o, sob, at);
      const orderDate = localDay(o.date, m.cfg.timeZone);
      if (!orderDate) { m.problems.stop('orderflow.dates', `${at}: no order date`); continue; }
      const v = checked(m, 'orderflow.figures', at, () => {
        const batchRequired = yes(o.isBatchRequired, 'isBatchRequired');
        const batches = checkBatches((o.batches ?? []).map((x: Doc) => ({
          id: String(x._id), name: x.batchName, quantity: x.qty, mfgDate: localDay(x.mfgDate, m.cfg.timeZone), expDate: localDay(x.expDate, m.cfg.timeZone), duration: x.duration,
        })));
        if (batchRequired && !batches.length) throw new Error('it is in batches (isBatchRequired) but has none');
        if (!batchRequired && batches.length) throw new Error(`it has ${batches.length} batches but is not in batches (isBatchRequired false)`);
        const quantity = int(o.totalQuantity, 'The quantity', 1);
        const sum = batches.reduce((t, x) => t + x.quantity, 0);
        if (batches.length && sum !== quantity) throw new Error(`its batches add up to ${sum}, not its quantity ${quantity}`);
        const gsm = int(o.gsm ?? product?.gsm, 'The GSM', 1);
        if (gsm > 999) throw new Error(`the GSM ${gsm} is more than 999`);
        const etcDays = o.etc === undefined || o.etc === null ? 15 : int(o.etc, 'The ETC (days)', 1);
        if (etcDays > 99) throw new Error(`the ETC ${etcDays} is more than 99 days`);
        const artworkKind = text(o.artWork) ?? 'new';
        if (!['new', 'repeat'].includes(artworkKind)) throw new Error(`artwork "${artworkKind}" is not new or repeat`);
        const batchMode = text(o.batchCreationMode) ?? 'auto';
        if (!['auto', 'manual'].includes(batchMode)) throw new Error(`batch creation mode "${batchMode}" is not auto or manual`);
        const rate = checkRate(fig?.rate);
        const notes = [text(o.extraNotes), text(o.comment) ? `Comment: ${text(o.comment)}` : null].filter(Boolean).join('\n') || null;
        return {
          batchRequired, batches, quantity, gsm, etcDays, artworkKind, batchMode, rate, poNo: optionalText(o.poNo, 'PO number', 50), artworkNumber: optionalText(o.artWorkNumber, 'Artwork number', 20),
          extraNotes: optionalText(notes, 'Extra notes', 2000),
        };
      });
      const delivery = deliveryOf(m, o, at);
      if (!s || !fig || !v || !clientId || !productId || !orderModeId || !categoryId) continue;
      if ((text(o.deliveryAt) === 'office' || text(o.deliveryAt) === 'factory') && !delivery.deliveryAddressId) unplaced += 1;
      const createdBy = m.user(o.createdBy, at);
      b.doc({
        id, docType: 'OR', number: flowNumber(m, 'orderreceiveds', o), status: s.status, createdBy, createdAt: o.createdAt ?? null, updatedAt: o.updatedAt ?? null,
        source: { collection: 'orderreceiveds', id: String(o._id), status: sourceStatus('orderreceiveds', o) },
      });
      b.row(ordersReceived, {
        id, tenantId: m.tenantId, companyId: m.companyId, plantId: m.plantId, orderDate, orderModeId, poNo: v.poNo, poDate: localDay(o.poDate, m.cfg.timeZone), clientId, productId, categoryId, paperTypeId,
        gsm: v.gsm, rate: v.rate === null ? null : String(v.rate), quantity: v.quantity, batchRequired: v.batchRequired, batchMode: v.batchMode, ...delivery,
        artworkKind: v.artworkKind, artworkNumber: v.artworkNumber, etcDays: v.etcDays, extraNotes: v.extraNotes, cancelReason: s.cancelReason,
        createdBy, createdAt: o.createdAt ?? m.cfg.goLive, updatedAt: o.updatedAt ?? o.createdAt ?? m.cfg.goLive,
      });
      b.map('orderreceiveds', o._id, 'orders_received', id);
      v.batches.forEach((x, i) => {
        const batchId = m.id('orderreceiveds.batches', x.id);
        batchRows.push({ id: batchId, tenantId: m.tenantId, orderId: id, lineNo: i + 1, name: x.name, quantity: x.quantity, mfgDate: x.mfgDate, expDate: x.expDate, duration: x.duration });
        b.map('orderreceiveds.batches', x.id, 'order_batches', batchId);
      });
      if ((o.rate === undefined || o.rate === null) && v.rate !== null) rateFromSob.push(`${at}: ${v.rate}`);
    }
    // After their orders (the foreign key)
    b.rows(orderBatches, batchRows);
    listed(b, 'Orders with no rate of their own, taking their SOB\'s', rateFromSob);
    b.note(`${m.src.count('orderreceiveds')} orders, ${batchRows.length} batches${unplaced ? `; ${unplaced} delivered to an office / factory address the client no longer has as such (the address text kept)` : ''}`);
    b.note('Orders fully dispatched in the current app stay complete here: the current app has no closed status (the dispatch move may close them)');
    return b.build();
  },
};

// ---------------------------------------------------------------------------------------------------------------
// SOBs

export const sobsStep: Step = {
  type: 'sobs',
  label: 'Sales order bookings (SOB)',
  plan: (m: Move) => {
    const b = m.builder('sobs', 'Sales order bookings (SOB)');
    const noSide: string[] = []; const logged: string[] = [];
    for (const sob of m.src.all('salesorderbookings')) {
      b.read += 1;
      const at = label(m, 'salesorderbookings', sob);
      const s = docOf(m, 'salesorderbookings', sob, at);
      const orderId = m.ref('orderreceiveds', sob.orderReceivedId, `${at}'s order`);
      const { values, problems } = sobProcess(m, sob);
      problems.forEach((p) => m.problems.stop('orderflow.sob_process', `${at}: ${p}`));
      if (!s || !orderId || problems.length) continue;
      const id = m.id('salesorderbookings', sob._id);
      const createdBy = m.user(sob.createdBy, at);
      b.doc({
        id, docType: 'SOB', number: flowNumber(m, 'salesorderbookings', sob), status: s.status, createdBy, createdAt: sob.createdAt ?? null, updatedAt: sob.updatedAt ?? null,
        source: { collection: 'salesorderbookings', id: String(sob._id), status: sourceStatus('salesorderbookings', sob) }, from: [{ id: orderId, relation: 'booked_as' }],
      });
      b.row(salesOrderBookings, {
        id, tenantId: m.tenantId, companyId: m.companyId, plantId: m.plantId, orderId, ...values, completedAt: s.status === 'complete' ? sob.completedAt ?? null : null, cancelReason: s.cancelReason,
        createdBy, createdAt: sob.createdAt ?? m.cfg.goLive, updatedAt: sob.updatedAt ?? sob.createdAt ?? m.cfg.goLive,
      });
      b.map('salesorderbookings', sob._id, 'sales_order_bookings', id);
      if (s.status === 'complete' && !values.processSide) noSide.push(at);
      if ((sob.quantityLogs ?? []).length) logged.push(`${at}: ${sob.quantityLogs.length} change(s)`);
    }
    listed(b, 'SOBs complete without their process side (the platform asks it before completing; moved as they are)', noSide);
    listed(b, 'SOBs with Update Quantity changes in their log, not moved as change documents (the order keeps the quantity now)', logged);
    b.note(`${m.src.count('salesorderbookings')} SOBs (each side's printing, finishing, binding and pesting by their masters)`);
    return b.build();
  },
};

// ---------------------------------------------------------------------------------------------------------------
// ArtWorks

export const artworksStep: Step = {
  type: 'artworks',
  label: 'ArtWorks (design approvals)',
  plan: (m: Move) => {
    const b = m.builder('artworks', 'ArtWorks (design approvals)');
    const versioned: string[] = [];
    for (const aw of m.src.all('artworks')) {
      b.read += 1;
      const at = label(m, 'artworks', aw);
      const s = docOf(m, 'artworks', aw, at);
      const sobId = m.ref('salesorderbookings', aw.salesOrderBookingId, `${at}'s SOB`);
      const sob = sobOfArtwork(m, aw);
      const order = sob ? orderOfSob(m, sob) : undefined;
      if (sob && !order) { m.problems.stop('reference.dangling', `${at}: its SOB ${sob.sobNo} names order ${refId(sob.orderReceivedId)}, which the current app does not have`); continue; }
      // The figures the ArtWork copied from its order: the platform reads them from the order
      if (order) {
        const differs = ([['artwork number', aw.artWorkNumber, order.artWorkNumber], ['quantity', aw.totalQuantity, order.totalQuantity], ['product', refId(aw.product), refId(order.product)]] as const)
          .filter(([, a, x]) => text(a) && text(x) && String(a).trim() !== String(x).trim()).map(([w, a, x]) => `${w} ${String(a)} here, ${String(x)} on ${order.orderNo}`);
        if (differs.length) { m.problems.stop('orderflow.artwork_figures', `${at}: other figures than its order's (the platform keeps them once, on the order): ${differs.join('; ')}`); continue; }
      }
      const send = (aw.sendForApproval ?? {}) as Doc;
      const v = checked(m, 'orderflow.artwork_details', at, () => {
        const nvzList = (aw.nvz ?? []) as string[];
        const nvz = nvzList.length ? checkNvz(nvzList, aw.otherNvz) : { nvz: [], otherNvz: null };
        const revisions = checkRevisions(((aw.correctionInformation?.information ?? []) as Doc[]).map((r) => ({
          date: localDay(r.date, m.cfg.timeZone), designerId: m.user(r.designerName, `${at}'s revision`), revisionNo: typeof r.revisionNo === 'number' ? r.revisionNo : Number(r.revisionNo),
          reason: text(r.reason), otherReason: text(r.otherReason),
        })));
        const extra = [text(aw.extraNotes), text(aw.reference) ? `Reference: ${text(aw.reference)}` : null].filter(Boolean).join('\n') || null;
        return {
          clientArtworkNumber: optionalText(aw.clientArtWorkNumber, 'Client artwork number', 50), ...nvz, extraNotes: optionalText(extra, 'Extra notes', 2000), comment: optionalText(aw.comment, 'Comment', 2000),
          correctionRevisions: revisions, artworkEmail: emailOf(send.email, 'Artwork email'),
          viewerEmails: [...new Set(((send.viewerEmails ?? []) as unknown[]).map((e, i) => emailOf(e, `Viewer email ${i + 1}`)).filter((e): e is string => !!e))],
        };
      });
      if (!s || !sobId || !order || !v) continue;
      const versions = (aw.versions ?? []) as Doc[];
      const latest = versions[versions.length - 1];
      if (versions.length) versioned.push(`${at}: ${versions.length} version(s), latest ${latest?.versionNumber ?? '?'} ${latest?.clientDecision ?? 'Pending'}${latest?.decisionAt ? ` on ${localDay(latest.decisionAt, m.cfg.timeZone)}` : ''}`);
      const approvedAt = s.status === 'approved' ? (aw.correctionInformation?.receivedApprovalDate ?? (/^approve/i.test(String(latest?.clientDecision ?? '')) ? latest?.decisionAt : null) ?? null) : null;
      const id = m.id('artworks', aw._id);
      const createdBy = m.user(aw.createdBy, at);
      b.doc({
        id, docType: 'AW', number: flowNumber(m, 'artworks', aw), status: s.status, createdBy, createdAt: aw.createdAt ?? null, updatedAt: aw.updatedAt ?? null,
        source: { collection: 'artworks', id: String(aw._id), status: sourceStatus('artworks', aw) }, from: [{ id: sobId, relation: 'designed_as' }],
      });
      b.row(artworks, {
        id, tenantId: m.tenantId, companyId: m.companyId, plantId: m.plantId, sobId, orderId: m.id('orderreceiveds', order._id), ...v,
        designerId: m.user(send.designerName, `${at}'s designer`), currentVersion: versions.length ? Math.max(0, Number(latest?.versionNumber) || versions.length) : 0,
        approvedAt, cancelReason: s.cancelReason, createdBy, createdAt: aw.createdAt ?? m.cfg.goLive, updatedAt: aw.updatedAt ?? aw.createdAt ?? m.cfg.goLive,
      });
      b.map('artworks', aw._id, 'artworks', id);
    }
    listed(b, 'ArtWorks whose versions sent in the current app are not moved as versions (a platform decision belongs to the link it came through, which the current app does not keep)', versioned);
    b.note(`${m.src.count('artworks')} ArtWorks (${versioned.length} with versions sent: the document, its status and its current version moved, not the versions)`);
    return b.build();
  },
};

// ---------------------------------------------------------------------------------------------------------------
// Job Sheets

const sizeParts = (v: unknown): [string, string] => {
  const n = (x: unknown) => { const mm = String(x ?? '').trim().match(/^[\d.]+/); return mm ? String(parseFloat(mm[0])) : ''; };
  const parts = String(v ?? '').split(/[xX×]/);
  return parts.length >= 2 ? [n(parts[0]), n(parts[1])] : ['', ''];
};

/**
 * The paper item of a Job Sheet or Job Card (rule orderflow.paper), as the current app finds a Job Card's paper
 * master: same quality (case aside), GSM and sheet size either way round, the master not deleted; several such
 * papers: the one of the sheet's mill; exactly one, else the move stops
 */
export const paperOf = (m: Move, d: { quality: unknown; gsm: unknown; size: unknown; mill: unknown }): { id: string; name: string } | string => {
  const quality = text(d.quality);
  const gsm = Number(d.gsm);
  if (!quality || !(gsm > 0)) return `its paper can't be told: quality "${quality ?? ''}", GSM ${String(d.gsm ?? '')}`;
  const [L, W] = sizeParts(d.size);
  const n = (v: unknown) => { const mm = String(v ?? '').trim().match(/^[\d.]+/); return mm ? String(parseFloat(mm[0])) : ''; };
  let fits = m.src.all('paper').filter((p) => p.status !== 2 && Number(p.gsm) === gsm && nameKey(p.quality) === nameKey(quality))
    .filter((p) => (!L && !W) || (n(p.sizeLength) === L && n(p.sizeWidth) === W) || (n(p.sizeLength) === W && n(p.sizeWidth) === L));
  if (fits.length > 1 && text(d.mill)) fits = fits.filter((p) => nameKey(p.mill) === nameKey(d.mill));
  if (fits.length !== 1) return `${fits.length ? fits.length : 'no'} Paper master${fits.length === 1 ? '' : 's'} of ${quality}, ${gsm} GSM${L ? `, ${L} x ${W}` : ''}${text(d.mill) ? `, ${text(d.mill)}` : ''} (the current app's rule: exactly one)`;
  const it = itemIndex(m).byMaster.get(`paper:${fits[0]._id}`);
  return it ? { id: it.id, name: it.name } : `Paper master ${fits[0]._id} is not moved`;
};

/** A sheet's GSM: its rows' (one), else its orders' */
const sheetGsm = (m: Move, sheet: Doc): number | string => {
  const list = [...new Set(((sheet.artWorkDetails ?? []) as Doc[]).map((r) => Number(r.gsm)).filter((g) => g > 0))];
  if (list.length > 1) return `its rows have GSM ${list.join(' and ')}: one paper per sheet`;
  return list[0] ?? 0;
};

export const sheetPaper = (m: Move, sheet: Doc) => cached(m, `paper:${sheet._id}`, () => {
  const gsm = sheetGsm(m, sheet);
  if (typeof gsm === 'string') return gsm;
  const pt = m.src.byId('papertypes', sheet.paperType);
  return paperOf(m, { quality: text(sheet.quality) ?? pt?.name, gsm, size: sheet.jobPaperSize ?? sheet.jobSize, mill: sheet.mill });
});

/** A sheet's rows as the platform keeps them (artwork, SOB, order, UPS, production; batches), worked out once */
export const sheetRows = (m: Move, sheet: Doc) => cached(m, `rows:${sheet._id}`, () => {
  const problems: string[] = [];
  const notes: string[] = [];
  const rows: { id: string; sourceId: string; artworkId: string; sobId: string; orderId: string; ups: number; productionQty: number; completedQty: number; aw: Doc; sob: Doc; order: Doc; sobNo: string; artWorkNo: string;
    batches: { id: string; batchId: string | null; batchName: string; ups: number; productionQty: number; completedQty: number }[] }[] = [];
  const seen = new Set<string>();
  const closures: Record<string, unknown>[] = [];
  for (const [i, r] of ((sheet.artWorkDetails ?? []) as Doc[]).entries()) {
    const at = `row ${i + 1}`;
    const aw = m.src.byId('artworks', r.artWorkId);
    const sob = aw ? sobOfArtwork(m, aw) : undefined;
    const order = sob ? orderOfSob(m, sob) : undefined;
    if (!aw || !sob || !order) { problems.push(`${at}: its ArtWork ${refId(r.artWorkId) ?? '(none)'}${aw ? `, SOB ${refId(aw.salesOrderBookingId)}` : ''}${sob ? `, order ${refId(sob.orderReceivedId)}` : ''} is not in the current app`); continue; }
    if (seen.has(String(aw._id))) { problems.push(`${at}: ArtWork ${aw.artWorkNo} is on the sheet twice`); continue; }
    seen.add(String(aw._id));
    // "Set to 0" on the Pending Qty report (rule orderflow.pending_closures, lead decision 2026-11-01): carried as the
    // platform's pending closures, so those orders do not come back as open
    const closed = [r, ...((r.artWorkBatches ?? []) as Doc[])].filter((x) => x.pendingQtyManuallyClosed === true || x.setToZeroAt);
    for (const [k, x] of closed.entries()) {
      const ofBatch = x !== r;
      const ob = ofBatch ? ((order.batches ?? []) as Doc[]).find((y) => String(y._id) === String(x.batchId ?? '')) ?? ((order.batches ?? []) as Doc[]).find((y) => nameKey(y.batchName) === nameKey(x.batchName)) : undefined;
      const orderQty = Number(ofBatch ? (ob?.qty ?? x.orderQty) : order.quantity) || 0;
      const pending = Number(x.setToZeroPreviousPendingQty);
      if (!Number.isFinite(pending) || pending === 0) { problems.push(`${at} (${sob.sobNo}): its "Set to 0" does not keep the pending quantity it closed`); continue; }
      const said = text(x.setToZeroDisplayReason) ?? ([text(x.setToZeroReason), text(x.setToZeroReasonText)].filter(Boolean).join(': ') || text(x.pendingQtyManuallyClosedReason));
      closures.push({
        id: m.id('jobsheetpreparations.closures', `${sheet._id}:${i}:${k}`), tenantId: m.tenantId, companyId: m.companyId, plantId: m.plantId, sheetId: m.id('jobsheetpreparations', sheet._id),
        orderId: m.id('orderreceiveds', order._id), batchId: ob ? m.id('orderreceiveds.batches', ob._id) : null, batchName: ofBatch ? String(text(x.batchName) ?? ob?.batchName ?? '') : null,
        orderQty, producedQty: orderQty - pending, pendingQty: pending,
        reason: said && said.length >= 5 ? said : `Set to 0 in the current app${said ? ` (${said})` : ''}`,
        closedBy: m.user(x.setToZeroBy, `${at} (set to 0 by)`), closedAt: dateOf(x.setToZeroAt) ?? dateOf(sheet.updatedAt) ?? m.cfg.goLive,
      });
    }
    try {
      const rowKey = r._id ? String(r._id) : `${sheet._id}:${i}`;
      const rowId = m.id('jobsheetpreparations.rows', rowKey);
      const batches = [];
      for (const [j, x] of ((r.artWorkBatches ?? []) as Doc[]).entries()) {
        const productionQty = Number(x.productionQty) || 0;
        if (productionQty === 0) { notes.push(`${at}: batch ${x.batchName} has nothing planned here: not moved as a row batch`); continue; }
        const batch = ((order.batches ?? []) as Doc[]).find((ob) => String(ob._id) === String(x.batchId ?? ''));
        if (!batch) notes.push(`${at}: batch ${x.batchName} is no longer one of ${order.orderNo}'s: kept by its name`);
        batches.push({
          id: m.id('jobsheetpreparations.rows.batches', `${rowKey}:${j}`), batchId: batch ? m.id('orderreceiveds.batches', batch._id) : null, batchName: String(text(x.batchName) ?? `Batch ${j + 1}`),
          ups: int(x.ups, `${at}, batch ${x.batchName}: UPS`, 1), productionQty: int(productionQty, `${at}, batch ${x.batchName}: production`, 1), completedQty: int(x.completedProductionQty ?? 0, `${at}, batch ${x.batchName}: completed`, 0),
        });
      }
      const ids = batches.map((x) => x.batchId).filter(Boolean);
      if (new Set(ids).size !== ids.length) throw new Error(`${at}: a batch is planned twice on the row`);
      rows.push({
        id: rowId, sourceId: rowKey, artworkId: m.id('artworks', aw._id), sobId: m.id('salesorderbookings', sob._id), orderId: m.id('orderreceiveds', order._id), aw, sob, order,
        sobNo: String(sob.sobNo ?? ''), artWorkNo: String(aw.artWorkNumber ?? order.artWorkNumber ?? ''),
        // With batches the row's UPS and production are their sums (as the platform keeps them)
        ups: batches.length ? batches.reduce((t, x) => t + x.ups, 0) : int(r.ups, `${at}: UPS`, 1),
        productionQty: batches.length ? batches.reduce((t, x) => t + x.productionQty, 0) : int(r.productionQty, `${at}: production`, 1),
        completedQty: batches.length ? batches.reduce((t, x) => t + x.completedQty, 0) : int(r.completedProductionQty ?? 0, `${at}: completed`, 0),
        batches,
      });
    } catch (e) { problems.push((e as Error).message); }
  }
  if (!rows.length && !problems.length) problems.push('no rows (a Job Sheet has at least one artwork)');
  return { rows, problems, notes, closures };
});

/** A whole-number figure as the current app computes it: an empty paper cut is 1, an empty wastage 0 */
const figure = (v: unknown, what: string, empty: number, min: number) => (text(v) === null ? empty : int(Number(text(v)), what, min));

export const jobSheetsStep: Step = {
  type: 'job-sheets',
  label: 'Job Sheets, their rows and batches',
  plan: (m: Move) => {
    const b = m.builder('job-sheets', 'Job Sheets, their rows and batches');
    const rowRows: Record<string, unknown>[] = [];
    const batchRows: Record<string, unknown>[] = [];
    const closureRows: Record<string, unknown>[] = [];
    const formula: string[] = []; const batchNotes: string[] = []; const unlinked: string[] = [];
    for (const sheet of m.src.all('jobsheetpreparations')) {
      b.read += 1;
      const at = label(m, 'jobsheetpreparations', sheet);
      const s = docOf(m, 'jobsheetpreparations', sheet, at);
      const paper = sheetPaper(m, sheet);
      if (typeof paper === 'string') m.problems.stop('orderflow.paper', `${at}: ${paper}`);
      const { rows, problems, notes, closures } = sheetRows(m, sheet);
      closureRows.push(...closures);
      problems.forEach((p) => m.problems.stop('orderflow.sheet_rows', `${at}: ${p}`));
      notes.forEach((n) => batchNotes.push(`${at}: ${n}`));
      const head = checked(m, 'orderflow.sheet_figures', at, () => {
        const frontImageUrl = text(sheet.frontImage);
        if (!frontImageUrl) throw new Error('no front image (the platform keeps a Job Sheet\'s front image)');
        return {
          jobSize: optionalText(text(sheet.jobSize) ?? text(sheet.jobPaperSize), 'Job size', 50), paperCut: figure(sheet.paperCut, 'The paper cut', 1, 1), wastage: figure(sheet.wastage, 'The wastage', 0, 0),
          machineName: optionalText(sheet.machineName, 'Machine name', 100), frontImageUrl, backImageUrl: text(sheet.backImage), notes: optionalText(sheet.extraNotes, 'Notes', 2000),
          sheetQuantity: int(Number(text(sheet.jobSheetQuantity) ?? 0), 'The job sheet quantity', 0),
        };
      });
      if (!s || typeof paper === 'string' || problems.length || !head) continue;
      const id = m.id('jobsheetpreparations', sheet._id);
      // Linked to the machine its name is (owner 2026-11-02); the name stays as typed
      const machineId = linkedMachine(m, head.machineName, at, unlinked);
      const createdBy = m.user(sheet.createdBy, at);
      b.doc({
        id, docType: 'JS', number: flowNumber(m, 'jobsheetpreparations', sheet), status: s.status, createdBy, createdAt: sheet.createdAt ?? null, updatedAt: sheet.updatedAt ?? null,
        source: { collection: 'jobsheetpreparations', id: String(sheet._id), status: sourceStatus('jobsheetpreparations', sheet) },
        from: rows.map((r) => ({ id: r.artworkId, relation: 'planned_in' })),
      });
      b.row(jobSheets, {
        id, tenantId: m.tenantId, companyId: m.companyId, plantId: m.plantId, paperItemId: paper.id, ...head, machineId, revision: 1,
        completedAt: s.status === 'complete' ? sheet.completedAt ?? null : null, cancelReason: s.cancelReason, createdBy, createdAt: sheet.createdAt ?? m.cfg.goLive, updatedAt: sheet.updatedAt ?? sheet.createdAt ?? m.cfg.goLive,
      });
      b.map('jobsheetpreparations', sheet._id, 'job_sheets', id);
      for (const [i, r] of rows.entries()) {
        rowRows.push({ id: r.id, tenantId: m.tenantId, sheetId: id, lineNo: i + 1, artworkId: r.artworkId, sobId: r.sobId, orderId: r.orderId, ups: r.ups, productionQty: r.productionQty, completedQty: r.completedQty });
        b.map('jobsheetpreparations.rows', r.sourceId, 'job_sheet_rows', r.id);
        r.batches.forEach((x, j) => batchRows.push({ id: x.id, tenantId: m.tenantId, rowId: r.id, lineNo: j + 1, batchId: x.batchId, batchName: x.batchName, ups: x.ups, productionQty: x.productionQty, completedQty: x.completedQty }));
      }
      // The sheet keeps the current app's figure (point in time); the platform's own formula is shown when it differs
      const platform = sheetQuantityOf(positionsOf(rows));
      if (platform !== head.sheetQuantity) formula.push(`${at}: ${head.sheetQuantity} kept, the platform's formula gives ${platform}`);
    }
    b.rows(jobSheetRows, rowRows);
    b.rows(jobSheetBatches, batchRows);
    b.rows(jobSheetPendingClosures, closureRows);
    listed(b, 'Job Sheets whose quantity the platform\'s formula (the most any position needs) would give otherwise (the current app\'s figure kept)', formula);
    listed(b, 'Job Sheet row batches', batchNotes);
    listed(b, 'Job Sheets whose machine name is no machine (kept as typed, not linked: link them on the platform)', unlinked);
    b.note(`${m.src.count('jobsheetpreparations')} Job Sheets (numbered by their Job Card No, the number the current app knows them by), ${rowRows.length} rows, ${batchRows.length} row batches`);
    return b.build();
  },
};

// ---------------------------------------------------------------------------------------------------------------
// Job Cards

export const jobCardsStep: Step = {
  type: 'job-cards',
  label: 'Job Cards',
  plan: (m: Move) => {
    const b = m.builder('job-cards', 'Job Cards');
    const nums = jobCardNumbers(m);
    nums.problems.forEach((p) => m.problems.stop('orderflow.numbers', p));
    nums.oneOpen.forEach((p) => m.problems.stop('jobcards.one_open', p));
    const sheetsDiffer: string[] = []; const renumbered: string[] = [];
    const cardRows: Record<string, unknown>[] = [];
    const cardBatches: Record<string, unknown>[] = [];
    for (const card of m.src.all('jobcardgenerates')) {
      b.read += 1;
      const at = label(m, 'jobcardgenerates', card);
      const s = docOf(m, 'jobcardgenerates', card, at);
      const sheetId = m.ref('jobsheetpreparations', card.jobCardNo, `${at}'s Job Sheet`);
      const sheet = m.src.byId('jobsheetpreparations', card.jobCardNo);
      if (!s || !sheetId || !sheet || !flowNumber(m, 'jobcardgenerates', card)) continue;
      // Its paper by the same rule from its own quality, GSM, size and mill (the card keeps what it was made with)
      const pt = m.src.byId('papertypes', card.paperType);
      const paper = paperOf(m, { quality: text(card.quality) ?? pt?.name, gsm: card.gsm ?? sheetGsm(m, sheet), size: card.sheetSize ?? sheet.jobPaperSize, mill: card.mill });
      if (typeof paper === 'string') { m.problems.stop('orderflow.paper', `${at}: ${paper}`); continue; }
      const { rows: sRows } = sheetRows(m, sheet);
      const rows: JobCardRow[] = [];
      const sobDocs = new Map<string, Doc>();
      let rowProblem = false;
      for (const [i, r] of ((card.artWorkDetails ?? []) as Doc[]).entries()) {
        const sr = sRows.find((x) => x.sobNo === String(r.sobNo ?? '') && (!text(r.artWorkNo) || x.artWorkNo === String(r.artWorkNo)));
        if (!sr) { m.problems.stop('orderflow.card_rows', `${at}: row ${i + 1} (${r.sobNo ?? ''} ${r.artWorkNo ?? ''}) is on no row of its Job Sheet ${sheet.jobCardNo}`); rowProblem = true; continue; }
        sobDocs.set(sr.sobId, sr.sob);
        try {
          rows.push({
            artworkId: sr.artworkId, artworkNumber: String(sr.aw.artWorkNo ?? ''), sobId: sr.sobId, sobNumber: String(sr.sob.sobNo ?? ''), orderId: sr.orderId, orderNumber: String(sr.order.orderNo ?? ''),
            clientName: String(r.clientName ?? ''), productName: String(r.productName ?? ''), ups: int(r.ups, `row ${i + 1}: UPS`, 1), orderQuantity: int(r.orderQuantity, `row ${i + 1}: order quantity`, 0),
            productionQty: int(r.productionQty, `row ${i + 1}: production`, 0),
            batches: ((r.artWorkBatches ?? []) as Doc[]).map((x) => ({
              batchId: sr.batches.find((y) => nameKey(y.batchName) === nameKey(x.batchName))?.batchId ?? null, name: String(x.batchName ?? ''),
              orderQuantity: x.orderQty === undefined || x.orderQty === null ? null : Number(x.orderQty), ups: Number(x.ups) || 0, productionQty: Number(x.productionQty) || 0,
            })),
          });
        } catch (e) { m.problems.stop('orderflow.card_rows', `${at}: ${(e as Error).message}`); rowProblem = true; }
      }
      if (!rows.length && !rowProblem) { m.problems.stop('orderflow.card_rows', `${at}: no rows`); rowProblem = true; }
      const sobIds = [...new Set(rows.map((r) => r.sobId))];
      const sobs = sobIds.map((sid) => sobDocs.get(sid) as Doc);
      const process: JobCardProcess = {
        sobs: sobs.map((x) => {
          const v = sobProcess(m, x).values;
          return {
            sobId: m.id('salesorderbookings', x._id), sobNumber: String(x.sobNo ?? ''), processSide: v.processSide as string | null, boxStyle: v.boxStyle as string | null, sizeInMm: v.sizeInMm as string | null,
            front: v.front, back: v.back,
            finishing: { dieCut: v.dieCut, emboss: v.emboss, dieCutEmboss: v.dieCutEmboss, cutting: v.cutting, folding: v.folding, bindingId: v.bindingId, pestingId: v.pestingId, backToBackPesting: v.backToBackPesting, windowPesting: v.windowPesting, comment: v.comment },
          };
        }),
        colours: coloursOf(sobs.flatMap((x) => [sobProcess(m, x).values.front, sobProcess(m, x).values.back]).filter(Boolean)),
      };
      const fig = checked(m, 'orderflow.card_figures', at, () => {
        const sheetQuantity = int(Number(text(card.jobSheetQuantity) ?? 0), 'The job sheet quantity', 1);
        const paperSheets = int(Number(text(card.paperSheetQty) ?? text(card.totalSheet) ?? 0), 'The paper sheets (paperSheetQty)', 1);
        return { sheetQuantity, wastage: figure(card.wastage, 'The wastage', 0, 0), paperCut: figure(card.paperCut, 'The paper cut', 1, 1), paperSheets };
      });
      if (rowProblem || !fig || sobs.some((x) => !x)) continue;
      const id = m.id('jobcardgenerates', card._id);
      const createdBy = m.user(card.createdBy, at);
      b.doc({
        id, docType: 'JC', number: flowNumber(m, 'jobcardgenerates', card), status: s.status, createdBy, createdAt: card.createdAt ?? null, updatedAt: card.updatedAt ?? null,
        source: { collection: 'jobcardgenerates', id: String(card._id), status: sourceStatus('jobcardgenerates', card) },
        from: [{ id: sheetId, relation: 'produced_as' }, ...sobIds.map((sid) => ({ id: sid, relation: 'produced_as' }))],
      });
      b.row(jobCards, {
        id, tenantId: m.tenantId, companyId: m.companyId, plantId: m.plantId, sheetId, sheetRevision: 1, typedNumber: true, paperItemId: paper.id, paperName: paper.name,
        // Its sheet's machine, linked as the sheet's is (the sheet's list says the names that are no machine)
        jobSize: text(card.jobSize) ?? text(card.sheetSize), machineId: linkedMachine(m, text(sheet.machineName), at, []), machineName: text(sheet.machineName), ...fig, process, notes: text(card.extraNotes),
        completedAt: null, cancelReason: s.cancelReason, createdBy, createdAt: card.createdAt ?? m.cfg.goLive, updatedAt: card.updatedAt ?? card.createdAt ?? m.cfg.goLive,
      });
      b.map('jobcardgenerates', card._id, 'job_cards', id);
      // Its rows (job_card_rows, job_card_row_batches), written after every card
      rows.forEach((r, i) => {
        const rowId = m.id('jobcardgenerates.rows', `${card._id}:${i}`);
        cardRows.push({
          id: rowId, tenantId: m.tenantId, cardId: id, lineNo: i + 1, artworkId: r.artworkId, artworkNumber: r.artworkNumber, sobId: r.sobId, sobNumber: r.sobNumber,
          orderId: r.orderId, orderNumber: r.orderNumber, clientName: r.clientName, productName: r.productName, ups: r.ups, orderQuantity: r.orderQuantity, productionQty: r.productionQty,
        });
        r.batches.forEach((x, j) => cardBatches.push({
          id: m.id('jobcardgenerates.batches', `${card._id}:${i}:${j}`), tenantId: m.tenantId, rowId, lineNo: j + 1, batchId: x.batchId, name: x.name,
          orderQuantity: x.orderQuantity, ups: x.ups, productionQty: x.productionQty,
        }));
      });
      const platform = paperSheetsOf(fig);
      if (platform !== fig.paperSheets) sheetsDiffer.push(`${at}: ${fig.paperSheets} kept, the platform's formula gives ${platform}`);
      if (flowNumber(m, 'jobcardgenerates', card) !== text(sheet.jobCardNo)) renumbered.push(`${at} (its sheet's other card keeps ${sheet.jobCardNo})`);
    }
    b.rows(jobCardRows, cardRows);
    b.rows(jobCardRowBatches, cardBatches);
    listed(b, 'Job Cards whose paper sheets (what their MR asked) the platform\'s ceil((sheets + wastage) ÷ cut) would give otherwise (kept)', sheetsDiffer);
    listed(b, 'Job Cards numbered with /n (cancelled cards of a sheet whose other card keeps its Job Card No)', renumbered);
    b.note(`${m.src.count('jobcardgenerates')} Job Cards (numbered by their sheet's Job Card No; their rows and process as the platform keeps them, from the SOBs)`);
    inconsistentChains(m).forEach((line) => b.note(`Inconsistent chain (review after the move): ${line}`));
    return b.build();
  },
};

// ---------------------------------------------------------------------------------------------------------------
// Inconsistent chains: a cancelled document with documents made from it that are not cancelled (rule orderflow.chains)

export const inconsistentChains = (m: Move): string[] => cached(m, 'chains', () => {
  const st = (coll: string, d: Doc) => flowStatus(coll, d).status ?? '?';
  const name = (coll: string, d: Doc) => `${coll === 'jobsheetpreparations' ? 'Job Sheet ' : coll === 'jobcardgenerates' ? 'Job Card ' : ''}${flowNumber(m, coll, d) ?? d._id} (${st(coll, d)})`;
  const sheetsOf = (aw: Doc) => children(m).sheets.get(String(aw._id)) ?? [];
  const cardsOf = (sheet: Doc) => children(m).cards.get(String(sheet._id)) ?? [];
  const below = (coll: string, d: Doc): [string, Doc][] => {
    if (coll === 'orderreceiveds') return sobsOf(m, String(d._id)).flatMap((s) => [['salesorderbookings', s] as [string, Doc], ...below('salesorderbookings', s)]);
    if (coll === 'salesorderbookings') return (children(m).aws.get(String(d._id)) ?? []).flatMap((a) => [['artworks', a] as [string, Doc], ...below('artworks', a)]);
    if (coll === 'artworks') return sheetsOf(d).flatMap((s) => [['jobsheetpreparations', s] as [string, Doc], ...below('jobsheetpreparations', s)]);
    if (coll === 'jobsheetpreparations') return cardsOf(d).map((c) => ['jobcardgenerates', c] as [string, Doc]);
    return [];
  };
  const out: string[] = [];
  for (const coll of ['orderreceiveds', 'salesorderbookings', 'artworks', 'jobsheetpreparations']) {
    for (const d of m.src.all(coll)) {
      if (st(coll, d) !== 'cancelled') continue;
      const live = [...new Map(below(coll, d).map(([c, x]) => [`${c}:${x._id}`, [c, x] as [string, Doc]])).values()].filter(([c, x]) => st(c, x) !== 'cancelled');
      if (live.length) out.push(`${name(coll, d)} has, made from it and not cancelled: ${live.map(([c, x]) => name(c, x)).join(', ')}`);
    }
  }
  return out;
});

export const orderFlowSteps: Step[] = [ordersStep, sobsStep, artworksStep, jobSheetsStep, jobCardsStep];

export { placeName };
