/**
 * The order-flow scenarios' shared steps on the NEW PLATFORM, through its own API (backend/src/modules/**:
 * /admin/orders-received, /admin/sales-order-bookings, /admin/art-work, /admin/job-sheets, /admin/job-cards,
 * /admin/process-steps, /admin/material-requisitions): masters → Order (complete) → SOB (process, complete) → ArtWork
 * (approved) → Job Sheet (complete) → Job Card → MR. Same business steps, defaults and fact shapes as
 * scenarios/orderFlow/_chain.js (10,000 cartons, 6 UPS = 1,667 sheets, CMYK front), so compare.js can put the two side
 * by side.
 *
 * How the platform's answers are put in the current app's shapes (names and signs only, never a figure the platform
 * does not have):
 *   - ids are UUIDs (`id`), numbers `number` (OR-1, SOB-1, A-1 as the current app; Job Sheets JS-{YYYY}-{####}; Job
 *     Cards JC-{YYYY}-{####}, numbered by the platform: owner decision, auto number, typed allowed)
 *   - the order owns its quantity, PO number and batches: an SOB's or ArtWork's "total quantity" is its order's
 *   - record status (the current app's status 1 active / 3 cancelled) from the document's status: cancelled → 3,
 *     anything else → 1
 *   - ArtWork status: the platform's approved is the current app's complete (approved, ready for production); a Job
 *     Card's open is the current app's pending (not complete yet)
 *   - a Job Sheet's jobCardFlag (the current app's 'true' once a Job Card is made, 'pending' before or after its card
 *     is cancelled) from its document flow: a Job Card not cancelled → 'true'
 *   - a sheet row's colours are its SOB's front side (the platform keeps the process on the SOB, the current app
 *     copies it into the row); a Job Card row's are the card's own copy (process.sobs, kept when the card was made)
 *   - pendingQty: the current app keeps production − order on the row (negative: still to plan); the platform says
 *     what is still to plan (0 or more). Shown in the current app's sign. A Job Card row has none of its own: its
 *     sheet row's, as the current app copies it from the sheet
 *   - a Job Card's totalSheet = its paper sheets, ceil((printing sheets + wastage) ÷ cut); totalJobSheetQty =
 *     printing sheets + wastage
 *   - the quantity log (current app: SOB quantityLogs) from the order's change documents (the order owns the
 *     quantity), the reason as typed (the platform writes "Update Quantity on SOB-n: " before it)
 *   - foils / emboss records are the platform's process steps of those kinds (one per ArtWork): status pending / draft
 *     / cancelled as foilsStatus / embossStatus; the mode the team set (details.front.mode / details.mode; a reused
 *     block makes it repeat too, owner decision 2026-10-31); the description is the step's details
 * Every answer is recorded as { status, message } (compare.js --answers refused counts it only as refused or not).
 */
import { idOf, rowsOf } from '../../lib/client.js';

export const IMG = 'https://res.cloudinary.com/demo/image/upload/sample.jpg';
export const PAPER = 'Art Card - 300 GSM - ITC';
export const INKS = { c: 'Process Cyan', m: 'Process Magenta', y: 'Process Yellow', k: 'Process Black' };
const NO_COLOURS = { c: false, m: false, y: false, k: false, pantone: false };
export const front = () => ({ colors: { ...NO_COLOURS, c: true, m: true, y: true, k: true } });
export const back = () => ({ colors: { ...NO_COLOURS } });
export const blackOnly = () => ({ colors: { ...NO_COLOURS, k: true } });

export const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
export const answer = (res) => ({ status: res.status, message: res.body?.message ?? null });
export const recordStatus = (status) => (status === 'cancelled' ? 3 : 1);
const NAMES = { approved: 'complete', open: 'pending' };
export const statusName = (status) => NAMES[status] ?? status;

/** Item id → item type (the MR's lines carry the item, not its type) */
const itemTypes = new Map();
export const typeOf = (itemId) => itemTypes.get(itemId) ?? null;

/**
 * The masters an order needs (through their APIs, as the master screens do): paper type, category, client, product,
 * the paper (Art Card 300 GSM ITC, 23 × 36 in, Sheets) and the four process inks; the standard order modes come with
 * the reset. The process inks are set as the MR's inks (setting production.process_inks: the current app finds them
 * by name)
 */
export const masters = async (t) => {
  const { api } = t;
  // The current app's own code patterns (a new customer gets the platform's neutral CLI0001 / PRD00001)
  await api.ok.put('/settings/code_pattern.client', { value: 'PARC{####}' });
  await api.ok.put('/settings/code_pattern.product', { value: 'P{#####}{CAT}' });
  const paperType = await api.ok.post('/paper-types', { name: 'Art Card' });
  const category = await api.ok.post('/categories', { name: 'Box', paperTypeIds: [paperType.id] });
  const orderMode = rowsOf(await api.ok.get('/order-modes?limit=50')).find((o) => o.name === 'EMail');
  const client = await api.ok.post('/clients', {
    name: 'Parity Pharma Pvt Ltd', email: 'hetnpatel2004+parity-pharma-example-com@gmail.com',
    addresses: [{ kind: 'office', address: 'Ahmedabad', state: 'Gujarat', city: 'Ahmedabad', district: 'Ahmedabad', pincode: '380001' }],
  });
  const product = await api.ok.post('/products', { name: 'Parity 500 mg Carton', categoryId: category.id, clientId: client.id, gsm: 300, rate: 12.5, size: '125x60x70' });
  const paper = await api.ok.post('/items', { itemType: 'paper', attributes: { quality: 'Art Card', gsm: 300, mill: 'ITC', widthIn: 23, lengthIn: 36 }, hsnCode: '4810', rate: 9 });
  itemTypes.set(paper.id, 'paper');
  const inks = {};
  for (const [key, name] of Object.entries(INKS)) {
    inks[key] = await api.ok.post('/items', { itemType: 'ink', name, hsnCode: '3215' });
    itemTypes.set(inks[key].id, 'ink');
  }
  await api.ok.put('/settings/production.process_inks', { value: Object.fromEntries(Object.entries(inks).map(([k, v]) => [k, v.id])) });
  return { paperType, category, orderMode, client, product, paper, inks };
};

// The running number in the tags (PO-P1, AW-P1) is counted per scenario (its t), as in the current app's set
const counters = new WeakMap();
const nextSeq = (t) => { const n = (counters.get(t) || 0) + 1; counters.set(t, n); return n; };

/** A new order (pending), as the Order Received form takes it */
export const takeOrder = async (t, m, extra = {}) => {
  const [order] = await t.api.ok.post('/orders-received', {
    plantId: t.session.org.plantId, orderModeId: m.orderMode.id, clientId: m.client.id, productId: m.product.id, paperTypeId: m.paperType.id,
    poDate: day(-1), extraNotes: 'carton', ...extra,
  });
  return order;
};

/** The SOB's process as the current scenarios fill it (front CMYK, die cut, cutting, folding; foils, emboss) */
export const processOf = ({ foils = false, emboss = false } = {}) => ({
  sizeInMm: '125x60x70', boxStyle: 'Crash Lock Bottom', processSide: 'front',
  front: { ...front(), foils, foilsDetails: foils ? ['Gold'] : [] }, back: back(), emboss, dieCut: true, cutting: true, folding: true,
});

/** Approved by us without the client (the current app's ArtWork complete without sending for approval) */
export const approveArtWork = async (t, artWork) => {
  await t.api.ok.patch(`/art-work/${artWork.id}`, { nvz: ['No'] });
  return t.api.ok.post(`/art-work/${artWork.id}/approve-internal`, { imageUrl: IMG, note: 'final design' });
};

/**
 * Order → complete (its SOB) → SOB process → complete (its ArtWork) → ArtWork approved. repeat: a repeat order with
 * the same artwork number. processFields false: the current app completes such an SOB with nothing chosen; the
 * platform completes an SOB only once its process is said, so it gets the least (front side, CMYK)
 */
export const orderToArtWork = async (t, m, { artWorkNumber, repeat = false, foils = false, emboss = false, processFields = true, quantity = 10000 } = {}) => {
  const { api } = t;
  const tag = `P${nextSeq(t)}`;
  const order = await takeOrder(t, m, { quantity, poNo: `PO-${tag}`, artworkKind: repeat ? 'repeat' : 'new', artworkNumber: artWorkNumber || `AW-${tag}` });
  const { sob } = await api.ok.post(`/orders-received/${order.id}/complete`);
  await api.ok.patch(`/sales-order-bookings/${sob.id}`, processFields ? processOf({ foils, emboss }) : { processSide: 'front', front: front() });
  await api.ok.post(`/sales-order-bookings/${sob.id}/complete`);
  const aw = await api.ok.get(`/art-work/by-sob/${sob.id}`);
  await approveArtWork(t, aw);
  return {
    order: await api.ok.get(`/orders-received/${order.id}`),
    sob: await api.ok.get(`/sales-order-bookings/${sob.id}`),
    artWork: await api.ok.get(`/art-work/${aw.id}`),
  };
};

export const rowOf = ({ artWork }, { quantity = 10000 } = {}) => ({ artworkId: artWork.id, ups: 6, productionQty: quantity });

/** A Job Sheet over these orders' artworks (no Job Card yet), completed unless complete: false */
export const jobSheetOf = async (t, m, orders, { complete = true, quantity } = {}) => {
  const { api } = t;
  const sheet = await api.ok.post('/job-sheets', {
    plantId: t.session.org.plantId, paperItemId: m.paper.id, jobSize: '23x36', paperCut: 1, wastage: 0, frontImageUrl: IMG, notes: 'first notes',
    rows: orders.map((o) => rowOf(o, quantity ? { quantity } : {})),
  });
  if (complete) await api.ok.post(`/job-sheets/${sheet.id}/complete`, { withoutPdfReason: 'Parity scenario: no imposed PDF' });
  return api.ok.get(`/job-sheets/${sheet.id}`);
};

export const jobCardOf = async ({ api }, sheet) => {
  const made = await api.ok.post('/job-cards', { jobSheetId: sheet.id });
  return api.ok.get(`/job-cards/${made.id}`);
};

/** The card's MR (draft): its paper sheets and 1 Kg per process colour */
export const mrOf = async ({ api }, card) => (await api.ok.post(`/job-cards/${card.id}/material-requisition`, {})).mr;

export const updateQuantity = ({ api }, sob, quantity, batches) => api.post(
  `/sales-order-bookings/${idOf(sob.id || sob)}/update-quantity`,
  { quantity, ...(batches !== undefined ? { batches } : {}), reason: 'Client Change Request' },
);

/** The Job Cards made from a sheet that are not cancelled (open or complete) */
export const liveCards = async (t, sheet) => (await t.api.ok.get(`/job-sheets/${sheet.id}/flow`))
  .filter((f) => f.depth === 1 && f.docType === 'JC' && f.status !== 'cancelled');
export const jobCardFlag = async (t, sheet) => ((await liveCards(t, sheet)).length ? 'true' : 'pending');

const pendingAsCurrentApp = (pending) => (pending ? -pending : 0);

/** The plain values of a Job Sheet row that the flow decides (its SOB's colours and order's PO number now) */
export const sheetRowFacts = async (t, r) => {
  const sob = await t.api.ok.get(`/sales-order-bookings/${r.sobId}`);
  return {
    sobNo: r.sobNumber, poNo: sob.order.poNo, ups: r.ups, orderQuantity: r.orderQuantity, productionQty: r.productionQty,
    pendingQty: pendingAsCurrentApp(r.pendingQty), colors: sob.front.colors,
  };
};
export const sheetRows = async (t, sheet) => {
  const out = [];
  for (const r of sheet.rows) out.push(await sheetRowFacts(t, r));
  return out;
};

/** A Job Card's rows: its own copy (rows and the SOBs' process kept when it was made); pending from its sheet row */
export const cardRows = async (t, card) => {
  const sheet = await t.api.ok.get(`/job-sheets/${card.sheetId}`);
  const out = [];
  for (const r of card.rows) {
    const order = await t.api.ok.get(`/orders-received/${r.orderId}`);
    const onSheet = sheet.rows.find((x) => x.artworkId === r.artworkId);
    out.push({
      sobNo: r.sobNumber, poNo: order.poNo, ups: r.ups, orderQuantity: r.orderQuantity, productionQty: r.productionQty,
      pendingQty: pendingAsCurrentApp(onSheet?.pendingQty ?? 0), colors: card.process.sobs.find((s) => s.sobId === r.sobId)?.front.colors ?? null,
    });
  }
  return out;
};

/** The order's quantity changes, from its change documents: { from, to, reason as typed } */
export const quantityLog = async (t, order) => (await t.api.ok.get(`/documents/${order.id}/changes`))
  .filter((e) => e.action === 'update' && (e.changes || []).some((c) => c.field === 'quantity'))
  .map((e) => {
    const c = e.changes.find((x) => x.field === 'quantity');
    return { from: c.from, to: c.to, reason: (e.reason || '').replace(/^Update Quantity on [^:]+: /, '') || null };
  });
