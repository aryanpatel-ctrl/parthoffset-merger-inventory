/**
 * Shared steps of the order-flow scenarios, all through the API as the screens call it:
 * masters → Order (complete) → SOB (complete) → ArtWork (complete) → Job Sheet (complete) → Job Card → MR.
 * Defaults: 10,000 cartons, 6 UPS (1,667 sheets), CMYK front.
 */
import { idOf, rowsOf } from '../../lib/client.js';

export const front = () => ({ colors: { c: true, m: true, y: true, k: true, pantone: false }, pantoneInkCodes: [] });
export const back = () => ({ colors: { c: false, m: false, y: false, k: false, pantone: false }, pantoneInkCodes: [] });
export const blackOnly = () => ({ colors: { c: false, m: false, y: false, k: true, pantone: false }, pantoneInkCodes: [] });
const IMG = 'https://res.cloudinary.com/demo/image/upload/sample.jpg';
/** An answer as a fact: its code and message (compare.js --answers refused counts it only as refused or not) */
export const answer = (res) => ({ status: res.status, message: res.body?.message ?? null });

/** The masters an order needs (created through their APIs, as the master screens do) */
export const masters = async ({ api }) => {
  const paperType = await api.ok.post('/paper-type', { name: 'Art Card' });
  const category = await api.ok.post('/category', { name: 'Box', allowedPaperTypes: [idOf(paperType)] });
  const orderMode = await api.ok.post('/order-mode', { name: 'EMail' });
  const client = await api.ok.post('/client', {
    clientName: 'Parity Pharma Pvt Ltd', email: 'hetnpatel2004+parity-pharma-example-com@gmail.com', officeAddress: 'Ahmedabad',
    country: 'India', state: 'Gujarat', city: 'Ahmedabad',
  });
  const product = await api.ok.post('/product', { productName: 'Parity 500 mg Carton', category: idOf(category), client: idOf(client), gsm: 300, rate: 12.5, size: '125x60x70' });
  const paper = await api.ok.post('/paper', { quality: 'Art Card', gsm: 300, mill: 'ITC', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', hsnCode: '4810', purchaseRate: '9' });
  for (const name of ['Cyan', 'Magenta', 'Yellow', 'Black']) {
    await api.ok.post('/ink-and-chemical', { materialName: `Process ${name}`, unitSymbol: 'Kg', stockUom: 'Kg', hsnCode: '3215' });
  }
  return { paperType, category, orderMode, client, product, paper };
};

// The running number in the tags (PO-P1, AW-P1, JC-PAR-2) is counted per scenario (its t), so a scenario's facts are the
// same whether it runs alone (--only) or after other scenarios
const counters = new WeakMap();
const nextSeq = (t) => { const n = (counters.get(t) || 0) + 1; counters.set(t, n); return n; };

/** Order → complete → SOB complete → ArtWork complete. repeat: a repeat order with the same artwork number */
export const orderToArtWork = async (t, m, { artWorkNumber, repeat = false, foils = false, emboss = false, processFields = true, quantity = 10000 } = {}) => {
  const { api } = t;
  const tag = `P${nextSeq(t)}`;
  const created = await api.ok.post('/order-received', {
    date: new Date(Date.now() - 60e3).toISOString(), poDate: new Date(Date.now() - 864e5).toISOString(), orderMode: idOf(m.orderMode),
    client: idOf(m.client), product: idOf(m.product), products: [idOf(m.product)], category: idOf(m.category), paperType: idOf(m.paperType),
    poNo: `PO-${tag}`, gsm: 300, totalQuantity: quantity, deliveryAt: 'office', deliveryAtAddress: 'Ahmedabad', isBatchRequired: 'false',
    artWork: repeat ? 'repeat' : 'new', artWorkNumber: artWorkNumber || `AW-${tag}`, extraNotes: 'carton',
  });
  const order = created?.allCreated ? created.allCreated[0] : (Array.isArray(created) ? created[0] : created);
  await api.ok.patch(`/order-received/${idOf(order)}`, { orderReceivedStatus: 'complete' });
  const sobRes = await api.ok.get(`/sales-order-booking/by-order/${idOf(order)}`);
  const sob0 = rowsOf(sobRes)[0] || sobRes;
  await api.ok.patch(`/sales-order-booking/${idOf(sob0)}`, processFields ? {
    sizeInMm: '125x60x70', boxStyle: 'Crash Lock Bottom', artWork: repeat ? 'repeat' : 'new', printingFrontSide: front(), printingBackSide: back(),
    frontLamination: [], backLamination: [], foilsFrontSide: foils ? 'yes' : 'no', foilsFrontSideDetails: foils ? ['Gold'] : [], foilsBackSide: 'no',
    emboss: emboss ? 'yes' : 'no', dieCut: 'yes', cutting: 'yes', folding: 'yes', salesOrderBookingStatus: 'complete',
  } : { salesOrderBookingStatus: 'complete' });
  const awRes = await api.ok.get(`/art-work/by-sob/${idOf(sob0)}`);
  const aw0 = rowsOf(awRes)[0] || awRes;
  await api.ok.patch(`/art-work/${idOf(aw0)}`, { artWorkStatus: 'complete', sendForApproval: { status: 'no' }, correctionInformation: { correctionRequire: 'no', markAsFinalRevision: false } });
  return {
    order: await api.ok.get(`/order-received/${idOf(order)}`),
    sob: await api.ok.get(`/sales-order-booking/${idOf(sob0)}`),
    artWork: await api.ok.get(`/art-work/${idOf(aw0)}`),
  };
};

export const rowOf = (m, { sob, artWork }, { foils = false, emboss = false, quantity = 10000 } = {}) => ({
  artWorkId: idOf(artWork), productId: idOf(m.product), sobNo: sob.sobNo, artWorkNo: artWork.artWorkNumber, clientName: m.client.clientName, poNo: sob.poNo,
  productName: m.product.productName, paper: 'Art Card', gsm: 300, ups: 6, orderQuantity: quantity, productionQty: quantity, pendingQty: 0,
  printingFrontSide: front(), printingBackSide: back(), frontPantoneInkCode: [], backPantoneInkCode: [], dieCut: 'yes', artWorkStatus: 'complete',
  ...(foils ? { frontFoils: 'yes', frontFoilsDetails: ['Gold'] } : {}), ...(emboss ? { emboss: 'yes' } : {}),
});

/** A complete Job Sheet over these orders' artworks (no Job Card yet) */
export const jobSheetOf = async (t, m, orders, opts = {}) => {
  const { api } = t;
  const seq = nextSeq(t);
  const rows = orders.map((o) => rowOf(m, o, opts));
  const production = rows.reduce((sum, r) => sum + r.productionQty, 0);
  const ups = rows.reduce((sum, r) => sum + r.ups, 0);
  const sheet = await api.ok.post('/job-sheet-preparation', {
    jobCardNo: `JC-PAR-${seq}`, category: idOf(m.category), paperType: idOf(m.paperType), paperTypes: [idOf(m.paperType)], artWork: orders.map((o) => idOf(o.artWork)),
    jobPaperSize: '23x36', jobSheetQuantity: String(Math.ceil(production / ups)), quality: 'Art Card', mill: 'ITC',
    printingFrontSide: front(), printingBackSide: back(), frontImage: IMG, extraNotes: 'first notes', artWorkDetails: rows,
    ...(opts.machineName ? { machineName: opts.machineName } : {}),
  });
  await api.ok.patch(`/job-sheet-preparation/${idOf(sheet)}`, { jobSheetStatus: 'complete' });
  return api.ok.get(`/job-sheet-preparation/${idOf(sheet)}`);
};

export const jobCardOf = async ({ api }, sheet) => {
  const made = await api.ok.post(`/job-sheet-preparation/create-job-card/${idOf(sheet)}`, {});
  return api.ok.get(`/job-card-generate/${idOf(made.jobCard || made)}`);
};

export const mrOf = async ({ api }, card) => api.ok.post(`/inventory/material-requisition/simple-from-job-card/${idOf(card)}`, {});

export const updateQuantity = ({ api }, sob, newQuantity, batches = []) => api.put(
  `/sales-order-booking/${idOf(sob)}/update-quantity`,
  { newQuantity, batches, reason: 'Client Change Request', remark: 'parity' },
);

/** The plain values of a Job Sheet / Job Card row that the flow decides */
export const rowFacts = (r) => ({
  sobNo: r.sobNo, poNo: r.poNo, ups: Number(r.ups), orderQuantity: Number(r.orderQuantity), productionQty: Number(r.productionQty),
  pendingQty: Number(r.pendingQty), colors: r.printingFrontSide?.colors || null,
});
