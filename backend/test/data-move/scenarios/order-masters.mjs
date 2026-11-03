/**
 * The data move's own scenario for the order masters and the order flow (what the parity kit has none of), through
 * the current app's API as its screens call it: a registered client with its office, main factory and a factory unit,
 * an unregistered client with only its office (GST state from the address), an overseas client (no GSTIN, address
 * abroad), a client deleted; a second category and paper type, two more products; coatings (one Drip Off),
 * laminations, a binding, a pesting; two machines; a tooling vendor with an offset die, an emboss block and a foils
 * block made for a Job Card; an order whose SOB chooses a coating, a lamination and a pesting through to its Job
 * Card; an order in batches delivered to the client's factory; a pending order and a deleted one; reorder levels (the
 * paper's, a packing item's by name, one removed) and a paper with only a minimum stock level. Every email address
 * is one of the owner's test addresses.
 */
import { idOf, rowsOf } from '../../parity/lib/client.js';
import { back, front, jobCardOf, jobSheetOf, masters } from '../../parity/scenarios/orderFlow/_chain.js';

export const title = 'Order masters (clients with addresses, products, options, machines, tools) and an order flow that uses them';

const CH = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** A GSTIN with its check character (the platform checks it) */
const gstin = (first14) => {
  let sum = 0;
  for (let i = 0; i < 14; i += 1) { const p = CH.indexOf(first14[i]) * (i % 2 ? 2 : 1); sum += Math.floor(p / 36) + (p % 36); }
  return first14 + CH[(36 - (sum % 36)) % 36];
};
const day = (offset = 0) => new Date(Date.now() + offset * 864e5).toISOString();
const ym = (n) => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1)).toISOString(); };
const IN = { name: 'India', iso2: 'IN' };
const GJ = { name: 'Gujarat', iso2: 'GJ' };
const firstOf = (created) => (created?.allCreated ? created.allCreated[0] : (Array.isArray(created) ? created[0] : created));

export const run = async (t) => {
  const { api } = t;
  const m = await masters(t);

  // Client A: registered (GSTIN), office + main factory + one more unit, as the client screen saves them
  const factoryAddress = 'Plot 12, Changodar GIDC';
  await api.ok.put(`/client/${idOf(m.client)}`, {
    clientName: m.client.clientName, mailingName: 'Parity Pharma Private Limited', companyNumber: '+91 79 4000 1234', gstNo: gstin('24AABCP1234Q1Z'),
    officeAddress: 'Ashram Road', officeCountry: IN, officeState: GJ, officeCity: { id: 1, name: 'Ahmedabad' }, officeDist: 'Ahmedabad', officePincode: '380009',
    officeConcernPersonName: 'Meera Shah', officeConcernPersonPhoneNo: '9876500001', officeConcernPersonEmail: 'patelaryan2707+parity-office@gmail.com',
    isFactory: 'true', factoryAddress, factoryCountry: IN, factoryState: GJ, factoryCity: { id: 2, name: 'Changodar' }, factoryDist: 'Ahmedabad', factoryPincode: '382213',
    factoryConcernPersonName: 'Ravi Patel', factoryConcernPersonPhoneNo: '9876500002', factoryConcernPersonEmail: 'patelaryan2707+parity-factory@gmail.com',
    addMoreFactories: 'true', factoryUnits: [{ unitName: 'Unit 2, Sanand', address: 'Survey 44, Sanand GIDC', country: IN, state: GJ, city: { id: 3, name: 'Sanand' }, dist: 'Ahmedabad', pincode: '382110' }],
  });
  // Client B: unregistered, only an office in Maharashtra (its GST state from the address)
  const clientB = await api.ok.post('/client', {
    clientName: 'Mumbai Labels Co', email: 'patelaryan2707+mumbai-labels@gmail.com', officeAddress: 'Andheri East', officeCountry: IN,
    officeState: { name: 'Maharashtra', iso2: 'MH' }, officeCity: { id: 4, name: 'Mumbai' }, officeDist: 'Mumbai Suburban', officePincode: '400069',
  });
  // Client C: overseas (address abroad, its own tax number, no GSTIN)
  await api.ok.post('/client', {
    clientName: 'Gulf Cartons LLC', email: 'hetnpatel2004+gulf-cartons@gmail.com', officeAddress: 'Jebel Ali Free Zone, Dubai', officeCountry: { name: 'United Arab Emirates', iso2: 'AE' },
    gstNo: 'TRN100200300400003',
  });
  // Client D: made and deleted (moved inactive)
  const clientD = await api.ok.post('/client', {
    clientName: 'Closed Account Traders', officeAddress: 'Station Road', officeCountry: IN, officeState: GJ, officeCity: { id: 5, name: 'Vadodara' }, officeDist: 'Vadodara', officePincode: '390001',
  });
  await api.ok.delete(`/client/${idOf(clientD)}?reason=${encodeURIComponent('duplicate account')}`, { reason: 'duplicate account' });

  // A second paper type and category; two more products
  const maplitho = await api.ok.post('/paper-type', { name: 'Maplitho' });
  const label = await api.ok.post('/category', { name: 'Label', allowedPaperTypes: [idOf(maplitho)] });
  const productA2 = await api.ok.post('/product', { productName: 'Parity 250 mg Carton', category: idOf(m.category), client: idOf(m.client), gsm: 300, rate: 9.75, size: '110x50x60' });
  const productB = await api.ok.post('/product', { productName: 'Mumbai Label 100 ml', category: idOf(label), client: idOf(clientB), gsm: 90, rate: 0.85, size: '100x50' });

  // Production options
  await api.ok.post('/coating', { name: 'Drip Off' });
  const varnish = await api.ok.post('/coating', { name: 'Aqueous Varnish' });
  await api.ok.post('/lamination', { name: 'Gloss' });
  await api.ok.post('/lamination', { name: 'Matt' });
  await api.ok.post('/binding', { name: 'Center Pin' });
  await api.ok.post('/pesting', { name: 'Side' });

  // Machines: a printing machine with its plate size, a cutting machine without
  await api.ok.post('/machine', {
    machineIdentifier: 'MCH-PRINT-1', machineName: 'Heidelberg SM 74', machineType: 'Printing', plateType: 'CTP', plateSizeLength: '745', plateSizeWidth: '605', gripper: '10', underDepartment: 'Printing', machineSpeed: '12000',
  });
  // Its figures as the form takes them: a speed that is not a number (kept as typed, listed), make-ready, sheet sizes
  await api.ok.post('/machine', {
    machineIdentifier: 'MCH-CUT-1', machineName: 'Polar 115', machineType: 'Cutting', underDepartment: 'Post Press', machineSpeed: 'about 40 cuts/min',
    makeReadyTime: '20', maximumSheetSizeLength: '45', maximumSheetSizeWidth: '45', minimumSheetSizeLength: '10', minimumSheetSizeWidth: '8',
  });

  // A tooling vendor
  const vendor = await api.ok.post('/vendor', {
    vendorCode: 'PARV0201', vendorName: 'Shree Dies & Blocks', email: 'patelaryan2707+shree-dies@gmail.com', phoneNo: '9876500003', officeAddress: 'Odhav GIDC, Ahmedabad', country: 'India', state: 'Gujarat', city: 'Ahmedabad', pincode: '382415',
  });

  // An order of product A2 whose SOB chooses a coating, a lamination (by name, as the SOB screen keeps it) and a pesting,
  // through ArtWork, Job Sheet and Job Card
  const created = await api.ok.post('/order-received', {
    date: day(0), poDate: day(-1), orderMode: idOf(m.orderMode), client: idOf(m.client), product: idOf(productA2), products: [idOf(productA2)], category: idOf(m.category), paperType: idOf(m.paperType),
    poNo: 'PO-DM-1', gsm: 300, totalQuantity: 12000, deliveryAt: 'office', deliveryAtAddress: 'Ashram Road', isBatchRequired: 'false', artWork: 'new', artWorkNumber: 'AW-DM-1', extraNotes: 'varnished carton', etc: 10,
  });
  const order = firstOf(created);
  await api.ok.patch(`/order-received/${idOf(order)}`, { orderReceivedStatus: 'complete' });
  const sobRes = await api.ok.get(`/sales-order-booking/by-order/${idOf(order)}`);
  const sob = rowsOf(sobRes)[0] || sobRes;
  await api.ok.patch(`/sales-order-booking/${idOf(sob)}`, {
    sizeInMm: '110x50x60', boxStyle: 'Auto Lock Bottom', processSide: 'front', artWork: 'new', printingFrontSide: front(), printingBackSide: back(),
    frontCoating: [idOf(varnish)], frontLamination: ['Gloss'], backLamination: [], foilsFrontSide: 'no', foilsBackSide: 'no', emboss: 'no', dieCut: 'yes', cutting: 'yes', folding: 'yes',
    pesting: 'Side', comment: 'gloss lamination on the front', salesOrderBookingStatus: 'complete',
  });
  const awRes = await api.ok.get(`/art-work/by-sob/${idOf(sob)}`);
  const aw = rowsOf(awRes)[0] || awRes;
  await api.ok.patch(`/art-work/${idOf(aw)}`, { artWorkStatus: 'complete', nvz: ['Batch No'], clientArtWorkNumber: 'PP-250-V1', sendForApproval: { status: 'no' }, correctionInformation: { correctionRequire: 'no', markAsFinalRevision: false } });
  const o = { order: await api.ok.get(`/order-received/${idOf(order)}`), sob: await api.ok.get(`/sales-order-booking/${idOf(sob)}`), artWork: await api.ok.get(`/art-work/${idOf(aw)}`) };
  const m2 = { ...m, product: productA2 };
  const sheet = await jobSheetOf(t, m2, [o], { quantity: 12000 });
  await jobCardOf(t, sheet);

  // Tools made for that Job Card (its Job Card No), by the vendor
  for (const [path, extra] of [['/offset-die', { dieType: 'Flatbed' }], ['/emboss-block', { ref: 'EMB-REF-1' }], ['/foils-block', { ref: 'FOIL-REF-1' }]]) {
    const kind = path.slice(1).toUpperCase();
    await api.ok.post(path, { toolCode: `${kind}-001`, toolName: `${kind} for ${sheet.jobCardNo}`, clientName: idOf(m.client), vendorName: idOf(vendor), totalUps: '6', jobCardNo: sheet.jobCardNo, remark: 'made for the first run', ...extra });
  }

  // An order in batches delivered to the client's main factory (pending)
  await api.ok.post('/order-received', {
    date: day(0), poDate: day(-1), orderMode: idOf(m.orderMode), client: idOf(m.client), product: idOf(m.product), products: [idOf(m.product)], category: idOf(m.category), paperType: idOf(m.paperType),
    poNo: 'PO-DM-BATCH', gsm: 300, totalQuantity: 5000, deliveryAt: 'factory', deliveryAtAddress: factoryAddress, artWork: 'new', artWorkNumber: 'AW-DM-BATCH',
    isBatchRequired: 'true', batchCreationMode: 'manual', noOfBatches: 2,
    batches: [{ batchName: 'B1', qty: 3000, mfgDate: ym(0), expDate: ym(23), duration: '24' }, { batchName: 'B2', qty: 2000, mfgDate: ym(0), expDate: ym(23), duration: '24' }],
  });
  // Client B: a pending order and a deleted one
  const orderB = { date: day(0), poDate: day(-1), orderMode: idOf(m.orderMode), client: idOf(clientB), product: idOf(productB), products: [idOf(productB)], category: idOf(label), paperType: idOf(maplitho),
    gsm: 90, totalQuantity: 20000, deliveryAt: 'office', deliveryAtAddress: 'Andheri East', isBatchRequired: 'false', artWork: 'new' };
  await api.ok.post('/order-received', { ...orderB, poNo: 'PO-MUM-1', artWorkNumber: 'AW-MUM-1' });
  const gone = firstOf(await api.ok.post('/order-received', { ...orderB, poNo: 'PO-MUM-2', artWorkNumber: 'AW-MUM-2' }));
  await api.ok.delete(`/order-received/${idOf(gone)}`, { reason: 'client sent the PO twice' });

  // Reorder levels (rule items.reorder), as the Low stock screen saves them: the paper master's, a packing item's by
  // name, one removed; and a paper with only a minimum stock level on its master (no level set for it)
  await api.ok.post('/inventory/reorder/rules', { itemType: 'paper', item: idOf(m.paper), reorderLevel: 1500, reorderQty: 4000, leadTimeDays: 5 });
  await api.ok.post('/inventory/reorder/rules', { itemType: 'packing', itemName: 'Packing tape', unit: 'Pcs', reorderLevel: 20, reorderQty: 100, leadTimeDays: 2 });
  const glue = await api.ok.post('/inventory/reorder/rules', { itemType: 'other', itemName: 'Carton glue', unit: 'Kg', reorderLevel: 5, reorderQty: 10 });
  await api.ok.delete(`/inventory/reorder/rules/${idOf(glue)}`);
  await api.ok.post('/paper', { quality: 'Duplex Board', gsm: 350, mill: 'ITC', sizeWidth: '25', sizeLength: '36', stockUom: 'Sheets', hsnCode: '4810', minimumStockLevel: '800' });
};
