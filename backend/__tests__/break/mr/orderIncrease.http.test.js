/**
 * BREAK 2 / 5 (order increase): double clicks, increase vs undo at the same moment, increase → undo → increase again.
 * Built on the real factory flow (Order → SOB → ArtWork → Job Sheet → Job Card), as the existing aggressive suite does.
 */
const db = require('../../helpers/db');
const { build, MR, idOf, rowsOf, statuses, models } = require('./setup');
const { Client, Product, Category, PaperType, OrderMode, InkAndChemical } = require('../../../modules/master/models');
const Paper = require('../../../modules/master/models/paper.model');

beforeAll(db.connect);
afterAll(db.disconnect);
jest.setTimeout(10 * 60 * 1000);

let h; let masters;
beforeAll(async () => {
  h = await build();
  masters = {
    client: await Client.create({ clientCode: 'BRK01', clientName: 'Break Pharma Pvt Ltd', officeAddress: 'Ahmedabad', status: 1 }),
    product: await Product.create({ productName: 'Break 500 mg Carton', status: 1 }),
    box: await Category.create({ name: 'Box', status: 1 }),
    artCard: await PaperType.create({ name: 'Art Card', status: 1 }),
    email: await OrderMode.create({ name: 'Email', status: 1 }),
    paper: await Paper.create({ quality: 'Art Card', gsm: 300, mill: 'ITC', sizeWidth: '23', sizeLength: '36', stockUom: 'Sheets', hsnCode: '4810', purchaseRate: '9', status: 1 }),
  };
  for (const name of ['Cyan', 'Magenta', 'Yellow', 'Black']) {
    // eslint-disable-next-line no-await-in-loop
    await InkAndChemical.create({ materialName: `Process ${name}`, unitSymbol: 'Kg', stockUom: 'Kg', hsnCode: '3215', status: 1 });
  }
  masters.p186 = await InkAndChemical.create({ materialName: 'Pantone 186 C', unitSymbol: 'Kg', stockUom: 'Kg', hsnCode: '3215', status: 1 });
});

let orderSeq = 0;
const jobCardFromOrder = async ({ cartons = 10000, sheets = 1750, gsm = 300 } = {}) => {
  orderSeq += 1;
  const tag = `BK${orderSeq}`;
  const A = h.R;
  const created = await A.ok.post('/order-received', {
    date: new Date(Date.now() - 60e3).toISOString(), orderMode: idOf(masters.email), client: idOf(masters.client), products: [idOf(masters.product)],
    category: idOf(masters.box), paperType: idOf(masters.artCard), poNo: `BRK/PO/${tag}`, poDate: new Date(Date.now() - 864e5).toISOString(),
    gsm, totalQuantity: cartons, deliveryAt: 'office', deliveryAtAddress: 'Break Pharma, Ahmedabad', isBatchRequired: 'false',
    artWorkNumber: `AW-${tag}`, extraNotes: 'carton',
  });
  const order = Array.isArray(created) ? created[0] : created;
  await A.ok.patch(`/order-received/${idOf(order)}`, { orderReceivedStatus: 'complete' });
  const sobRes = await A.ok.get(`/sales-order-booking/by-order/${idOf(order)}`);
  const sob = rowsOf(sobRes)[0] || sobRes;
  const front = { colors: { c: true, m: true, y: true, k: true, pantone: true }, pantoneInkCodes: [idOf(masters.p186)] };
  const back = { colors: { c: false, m: false, y: false, k: true, pantone: false }, pantoneInkCodes: [] };
  await A.ok.patch(`/sales-order-booking/${idOf(sob)}`, {
    sizeInMm: '125x60x70', boxStyle: 'Crash Lock Bottom', artWork: 'new', printingFrontSide: front, printingBackSide: back,
    frontLamination: ['Gloss Thermal'], backLamination: [], foilsFrontSide: 'no', foilsBackSide: 'no',
    dieCut: 'yes', emboss: 'no', cutting: 'yes', folding: 'yes', pesting: 'Side+Bottom', salesOrderBookingStatus: 'complete',
  });
  const awRes = await A.ok.get(`/art-work/by-sob/${idOf(sob)}`);
  const artWork = rowsOf(awRes)[0] || awRes;
  await A.ok.patch(`/art-work/${idOf(artWork)}`, { artWorkStatus: 'complete', sendForApproval: { status: 'no' }, correctionInformation: { correctionRequire: 'no', markAsFinalRevision: false } });
  const sheet = await A.ok.post('/job-sheet-preparation', {
    jobCardNo: `JC-BK-${3000 + orderSeq}`, category: idOf(masters.box), paperType: idOf(masters.artCard), artWork: [idOf(artWork)],
    jobPaperSize: '23x36', jobSheetQuantity: String(sheets - Math.round(sheets * 0.05)), quality: 'Art Card', mill: 'ITC', totalSheet: sheets, wastage: Math.round(sheets * 0.05),
    printingFrontSide: front, printingBackSide: back,
    frontImage: 'https://res.cloudinary.com/demo/image/upload/job-sheet-front.jpg', // required since the merge (team rule)
    artWorkDetails: [{
      productId: idOf(masters.product), sobNo: sob.sobNo, artWorkNo: `AW-${tag}`, clientName: masters.client.clientName, poNo: `BRK/PO/${tag}`,
      productName: masters.product.productName, paper: 'Art Card', gsm, ups: 6, orderQuantity: cartons, productionQty: cartons, pendingQty: 0,
      printingFrontSide: front, printingBackSide: back, frontPantoneInkCode: [idOf(masters.p186)], backPantoneInkCode: [], artWorkStatus: 'complete',
    }],
  });
  await A.ok.patch(`/job-sheet-preparation/${idOf(sheet)}`, { jobSheetStatus: 'complete' });
  const made = await A.ok.post(`/job-sheet-preparation/create-job-card/${idOf(sheet)}`, {});
  return { order, sob, jobCard: made.jobCard || made };
};
const cardOf = async (jobCard, sob) => {
  const jc = await models.JobCardGenerate.findById(idOf(jobCard)).lean();
  return { qty: jc.artWorkDetails.find((a) => a.sobNo === sob.sobNo).orderQuantity, sheets: jc.totalSheet };
};
const approvedMain = async (jobCard) => {
  const mr = await h.R.ok.post(`${MR}/simple-from-job-card/${idOf(jobCard)}`, {});
  await h.submit(mr);
  await h.B.ok.post(`${MR}/${mr._id}/approve`, { comment: 'approved for production' });
  await h.B.post(`${MR}/${mr._id}/send-for-rfq`);
  return h.raw(mr);
};
const grow = (sob, who = h.R) => who.post(`${MR}/order-increase/${idOf(sob)}`);
const undo = (sob, who = h.R) => who.post(`${MR}/order-increase/${idOf(sob)}/undo`);
const incMrs = (jobCard) => models.MaterialRequisition.find({ jobCard: idOf(jobCard), 'supplementaryReason.category': 'order_increase', status: 1, mrStatus: { $ne: 'cancelled' } }).lean();

test('increase ×3 clicks at once: one MR; Job Card grown once', async () => {
  const { order, sob, jobCard } = await jobCardFromOrder({ cartons: 10000, sheets: 1750 });
  await approvedMain(jobCard);
  const start = await cardOf(jobCard, sob);
  await h.R.ok.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 13000, batches: [], reason: "Client Change Request", remark: "test" }); // the team's way since the merge
  const res = await Promise.all([grow(sob), grow(sob, h.R2), grow(sob)]);
  res.forEach((r) => expect(r.status).toBeLessThan(500));
  expect(res.filter((r) => r.status === 201)).toHaveLength(1);
  expect(await incMrs(jobCard)).toHaveLength(1);
  expect(await cardOf(jobCard, sob)).toEqual({ qty: 13000, sheets: start.sheets + 500 });
  await h.check('increase x3');
});

test('increase → undo → increase again → undo (ladder); Job Card back to start each time; undo twice refused', async () => {
  const { order, sob, jobCard } = await jobCardFromOrder({ cartons: 12000, sheets: 2100 });
  await approvedMain(jobCard);
  const start = await cardOf(jobCard, sob);
  for (let k = 0; k < 2; k += 1) {
    /* eslint-disable no-await-in-loop */
    await h.R.ok.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 18000, batches: [], reason: "Client Change Request", remark: "test" }); // the team's way since the merge
    const g = await grow(sob);
    expect(g.status).toBe(201);
    expect(await cardOf(jobCard, sob)).toEqual({ qty: 18000, sheets: start.sheets + 1000 });
    await h.check(`grown ${k}`, g.body.data);
    await h.R.ok.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 12000, batches: [], reason: "Client Change Request", remark: "test" }); // the team's way since the merge
    expect((await undo(sob)).status).toBe(200);
    expect((await undo(sob)).status).toBe(400);
    expect(await cardOf(jobCard, sob)).toEqual(start);
    expect(await incMrs(jobCard)).toHaveLength(0);
    await h.check(`undone ${k}`);
    /* eslint-enable no-await-in-loop */
  }
});

test('undo ×3 clicks at once: one undo, Job Card shrunk once', async () => {
  const { order, sob, jobCard } = await jobCardFromOrder({ cartons: 10000, sheets: 1750 });
  await approvedMain(jobCard);
  const start = await cardOf(jobCard, sob);
  await h.R.ok.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 16000, batches: [], reason: "Client Change Request", remark: "test" }); // the team's way since the merge
  expect((await grow(sob)).status).toBe(201);
  await h.R.ok.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 10000, batches: [], reason: "Client Change Request", remark: "test" }); // the team's way since the merge
  const res = await Promise.all([undo(sob), undo(sob, h.R2), undo(sob)]);
  res.forEach((r) => expect(r.status).toBeLessThan(500));
  expect(res.filter((r) => r.status === 200)).toHaveLength(1);
  expect(await cardOf(jobCard, sob)).toEqual(start);
  await h.check('undo x3');
});

test('increase (order up) and undo (order back down) racing after quick order edits: Job Card always equals what its MRs say', async () => {
  const { order, sob, jobCard } = await jobCardFromOrder({ cartons: 10000, sheets: 1750 });
  await approvedMain(jobCard);
  const start = await cardOf(jobCard, sob);
  await h.R.ok.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 16000, batches: [], reason: "Client Change Request", remark: "test" }); // the team's way since the merge
  expect((await grow(sob)).status).toBe(201);
  // Order back down, and somebody clicks "Create supplementary MR" on a stale page while another clicks Undo
  await h.R.ok.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 10000, batches: [], reason: "Client Change Request", remark: "test" }); // the team's way since the merge
  const res = await Promise.all([undo(sob), grow(sob, h.R2), h.R2.post(`${MR}/order-increase/${idOf(sob)}`, { expected: { mode: 'increase', to: 16000, extraSheets: 1000 } })]);
  res.forEach((r) => expect(r.status).toBeLessThan(500));
  const card = await cardOf(jobCard, sob);
  const open = await incMrs(jobCard);
  const fromMrs = open.reduce((t, m) => t + (m.orderIncrease?.grewJobCard === false ? 0 : Number(m.orderIncrease?.sheets) || 0), 0);
  expect({ sheets: card.sheets }).toEqual({ sheets: start.sheets + fromMrs });
  expect(statuses(res)).toContain(200);
  await h.check('increase vs undo');
});

test('a cancelled Job Card is not counted: Job Card cancelled and made again → the panel works on the new one (2026-10-29, SOB-62 said "on 2 Job Cards")', async () => {
  const { sob, jobCard } = await jobCardFromOrder({ cartons: 10000, sheets: 1750 });
  const sheetId = idOf((await models.JobCardGenerate.findById(idOf(jobCard)).lean()).jobCardNo);
  // The team's Cancel (Job Card Scheduling → Cancel): status 3, hidden from the lists
  await h.R.ok.put(`/job-card-generate/${idOf(jobCard)}`, { status: 3, editReasons: 'Order Hold', cancelReason: 'cancel JC-A' });
  const made = await h.R.ok.post(`/job-sheet-preparation/create-job-card/${sheetId}`, {});
  const jcB = made.jobCard || made;
  expect(String(idOf(jcB))).not.toBe(String(idOf(jobCard)));
  await approvedMain(jcB);
  const start = await cardOf(jcB, sob);
  await h.R.ok.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 13000, batches: [], reason: 'Client Change Request', remark: 'test' });

  const panel = await h.R.ok.get(`${MR}/order-increase/${idOf(sob)}`);
  expect(panel.reason || '').not.toMatch(/Job Cards/);
  expect(panel).toMatchObject({ applies: true, mode: 'increase', canCreate: true, from: 10000, to: 13000 });
  expect(String(idOf(panel.jobCard))).toBe(String(idOf(jcB)));
  expect((await grow(sob)).status).toBe(201);
  // Only the active card grows; the cancelled one keeps its quantity
  expect(await cardOf(jcB, sob)).toEqual({ qty: 13000, sheets: start.sheets + 500 });
  expect((await cardOf(jobCard, sob)).qty).toBe(10000);

  // Revoked (Reports → Cancelled Records → Revoke): two active cards again, and then the panel does refuse
  await models.JobCardGenerate.updateOne({ _id: idOf(jobCard) }, { $set: { status: 1 } });
  const two = await h.R.ok.get(`${MR}/order-increase/${idOf(sob)}`);
  expect(two.reason).toMatch(/is on 2 Job Cards/);
  await h.check('cancelled job card');
});
