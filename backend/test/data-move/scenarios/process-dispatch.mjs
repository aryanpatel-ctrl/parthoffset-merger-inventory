/**
 * The data move's own scenario (the parity kit makes no printing plates, coating plates, die drawings, dispatches or
 * shipping labels): through the current app's API as its screens call it, a tooling vendor and a printing machine,
 * three orders (one in batches) to their Job Cards, the process steps of two Job Sheets in several statuses, three
 * dispatches (one deleted) and three shipping labels (one deleted).
 *
 * Sending a plate (POST …/send-plate) checks the address on the internet (DNS MX lookup and an SMTP handshake) and
 * sends through smtp.gmail.com, and the vendor's reply comes in by the inbox poller (IMAP): nothing may leave the
 * machine here, and the app's update refuses plateLogs (only its own services append them). So what a send and the
 * poller write on the record (sendPlate's fields and its "Sent to Vendor" log; the poller's vendor response, its log
 * and "Vendor Response Received") is written as they write it, straight on the in-memory database the harness runs
 * (its control server's /mongo, 127.0.0.1 only). The vendor's first open (the public tracking link) and the
 * designer's action (no vendor email, no CC: no email goes out) are the app's own calls. Every email address is one
 * of the owner's test addresses.
 */
import { MongoClient, ObjectId } from 'mongodb';
import { idOf, rowsOf } from '../../parity/lib/client.js';
import { masters, orderToArtWork, jobSheetOf, jobCardOf } from '../../parity/scenarios/orderFlow/_chain.js';

export const title = 'Process steps (printing plate, coating plate, die drawing) in several statuses; dispatches and shipping labels';

const VENDOR_EMAIL = 'patelaryan2707+ajanta-plates@gmail.com';
const FILE = (name) => `https://files.parthoffset.example/plates/${name}.pdf`;
const day = (offset = 0) => new Date(Date.now() + offset * 864e5).toISOString();

// The current app's public tracking link is on its root (not /admin): the port it was started on (scenarios.mjs --port)
// The current app's port: the runner's (old-app/scenarios.mjs sets DATA_MOVE_OLD_APP_URL), else --port, else 4710
const portOf = () => { if (process.env.DATA_MOVE_OLD_APP_URL) return Number(new URL(process.env.DATA_MOVE_OLD_APP_URL).port); const i = process.argv.indexOf('--port'); return i > 0 ? Number(process.argv[i + 1]) : 4710; };

const recordsOf = async (t, kind, sheet) => {
  const filter = encodeURIComponent(JSON.stringify({ jobCardNo: idOf(sheet) }));
  return rowsOf(await t.api.ok.get(`/${kind}?filter=${filter}&status=all&limit=50`));
};
const stepOf = async (t, kind, processType, sheet) => {
  await t.api.ok.post(`/job-sheet-preparation/send-to-process-approval/${idOf(sheet)}`, { processType });
  const rows = (await recordsOf(t, kind, sheet)).filter((r) => r.status === 1);
  if (rows.length !== 1) throw new Error(`${kind} of ${sheet.jobCardNo}: ${rows.length} active records`);
  return rows[0];
};

/** The in-memory database the current app runs on (never a real server) */
const database = async (t) => {
  const { uri, db } = (await t.control.get('/mongo')).body;
  if (!/^mongodb:\/\/127\.0\.0\.1:/.test(uri)) throw new Error(`Not the in-memory database: ${uri}`);
  const client = new MongoClient(uri);
  await client.connect();
  return { col: (name) => client.db(db).collection(name), close: () => client.close() };
};

/** What sendPlate writes on a record (its own fields, Sent n where the kind counts, and its log) */
const send = async (col, id, { n, by, fileUrl, requirements, token, kindStatus, logAction }) => {
  const at = new Date();
  await col.updateOne({ _id: new ObjectId(id) }, {
    $set: {
      plateStatus: 'Sent to Vendor', sendPlate: 'Yes', plateFileUrl: fileUrl, plateRequirements: requirements, plateToken: token,
      plateMessageId: `<patelaryan2707+plate-${id}-${at.getTime()}@gmail.com>`, emailRecipients: { sendToVendor: true, sendToManual: false, manualEmail: '' },
      ...(kindStatus ? { [kindStatus]: `Sent ${n}` } : {}), 'plateTimestamps.sentDate': at, updatedAt: at,
    },
    $push: { plateLogs: { _id: new ObjectId(), action: logAction ?? `Sent to Vendor (Sent ${n})`, performedBy: new ObjectId(by), performedByName: 'E2E Admin', performedByRole: 'Designer', comments: requirements || `Plate details sent to recipient(s) (Sent ${n})`, fileUrl, token, timestamp: at } },
  });
};

/** What the inbox poller writes when the vendor replies by email */
const reply = async (col, id, { comments, fileUrl, from }) => {
  const at = new Date();
  await col.updateOne({ _id: new ObjectId(id) }, {
    $set: { plateStatus: 'Vendor Response Received', 'plateTimestamps.vendorResponseDate': at, plateFileUrl: '', plateRequirements: '', updatedAt: at },
    $push: {
      vendorResponses: { _id: new ObjectId(), comments, fileUrl, emailFrom: from, emailMessageId: `<patelaryan2707+reply-${id}-${at.getTime()}@gmail.com>`, receivedAt: at },
      plateLogs: { _id: new ObjectId(), action: 'Vendor Replied', performedByRole: 'Vendor', performedByName: 'Ajanta Plates', comments, fileUrl, timestamp: at },
    },
  });
};

export const run = async (t) => {
  const { api } = t;
  const me = t.session.user.id;
  const designer = t.session.approver;
  const m = await masters(t);
  const mongo = await database(t);
  // The client's office address complete (district and PIN code), as its edit screen saves it: the move needs it
  await api.ok.put(`/client/${idOf(m.client)}`, {
    clientName: m.client.clientName, officeAddress: 'Ashram Road, Ahmedabad', officeCountry: 'India', officeState: 'Gujarat', officeCity: 'Ahmedabad', officeDist: 'Ahmedabad', officePincode: '380009',
  });

  // A tooling vendor and a printing machine, as their master screens make them
  const vendor = await api.ok.post('/vendor', {
    vendorCode: 'PARV0101', vendorName: 'Ajanta Plates', email: VENDOR_EMAIL, phoneNo: '9876501234', officeAddress: 'Naroda GIDC, Ahmedabad', country: 'India', state: 'Gujarat', city: 'Ahmedabad', pincode: '382330',
  });
  const machine = await api.ok.post('/machine', {
    machineIdentifier: 'KOMORI-1', machineName: 'Komori LS40', machineType: 'Printing', plateType: 'CTP', plateSizeLength: '1030', plateSizeWidth: '790', gripper: '10',
  });

  // Orders A and B through their Job Cards (one Job Sheet each)
  const a = await orderToArtWork(t, m, { quantity: 10000 });
  const b = await orderToArtWork(t, m, { quantity: 8000 });
  // Their machines as typed (owner 2026-11-02: linked by name or code): the Komori by its code; a press no machine is
  // (kept as typed, not linked, and listed)
  const sheet1 = await jobSheetOf(t, m, [a], { quantity: 10000, machineName: 'komori-1' });
  const sheet2 = await jobSheetOf(t, m, [b], { quantity: 8000, machineName: 'Roland 700' });
  await jobCardOf(t, sheet1);
  await jobCardOf(t, sheet2);

  // Order C in batches (B1 3,000 + B2 2,000), dispatched per batch
  const ym = (n) => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1)).toISOString(); };
  const createdC = await api.ok.post('/order-received', {
    date: new Date(Date.now() - 60e3).toISOString(), poDate: day(-1), orderMode: idOf(m.orderMode), client: idOf(m.client), product: idOf(m.product), products: [idOf(m.product)],
    category: idOf(m.category), paperType: idOf(m.paperType), poNo: 'PO-DSP-BATCH', gsm: 300, totalQuantity: 5000, deliveryAt: 'office', deliveryAtAddress: 'Ahmedabad',
    artWork: 'new', artWorkNumber: 'AW-DSP-BATCH', isBatchRequired: 'true', batchCreationMode: 'manual', noOfBatches: 2,
    batches: [{ batchName: 'B1', qty: 3000, mfgDate: ym(0), expDate: ym(23), duration: '24' }, { batchName: 'B2', qty: 2000, mfgDate: ym(0), expDate: ym(23), duration: '24' }],
  });
  const orderC = createdC?.allCreated ? createdC.allCreated[0] : (Array.isArray(createdC) ? createdC[0] : createdC);
  await api.ok.patch(`/order-received/${idOf(orderC)}`, { orderReceivedStatus: 'complete' });
  const sobCRes = await api.ok.get(`/sales-order-booking/by-order/${idOf(orderC)}`);
  const sobC = await api.ok.get(`/sales-order-booking/${idOf(rowsOf(sobCRes)[0] || sobCRes)}`);
  await api.ok.patch(`/sales-order-booking/${idOf(sobC)}`, { salesOrderBookingStatus: 'complete' });

  // ---- Process steps of Job Sheet 1 ----
  // Printing plate: plates, an extra plate with its reason, machine, vendor, designer (a user id); sent once, then
  // opened by the vendor (the public tracking link): Viewed
  const plate1 = await stepOf(t, 'printing-plate', 'printing-plate', sheet1);
  await api.ok.put(`/printing-plate/${idOf(plate1)}`, {
    noOfFrontPlate: 4, noOfBackPlate: 0, printingPlateMachine: machine.machineName, vendorName: idOf(vendor), designerName: designer.id, date: day(),
    extraPlate: true, noOfExtraPlates: 1,
    extraPlateEntries: [{
      entryDesignerName: designer.name, entryDate: day(),
      extraFrontSide: { colors: { c: false, m: false, y: false, k: true, pantone: false }, pantoneInkCodes: [] },
      extraBackSide: { colors: { c: false, m: false, y: false, k: false, pantone: false }, pantoneInkCodes: [] },
      extraPlateDetails: { front: { k: 'Black text plate' }, back: {} }, extraPlateColorReasons: { front: { k: 'Plate scratched on the press' }, back: {} },
    }],
  });
  const token1 = 'a1'.repeat(24);
  await send(mongo.col('printingplates'), idOf(plate1), { n: 1, by: me, fileUrl: FILE('js1-front'), requirements: 'CTP plates, 0.3 mm', token: token1, kindStatus: 'printingPlateStatus' });
  const viewed = await fetch(`http://127.0.0.1:${portOf()}/printing-plate/download/${idOf(plate1)}/${token1}`, { redirect: 'manual' });
  t.check('the vendor\'s first open is answered with the file', viewed.status, 302);

  // Coating plate: one plate, colour K, an extra one with its reason, designer by name; complete
  const coat1 = await stepOf(t, 'coating-plate', 'coating-plate', sheet1);
  await api.ok.put(`/coating-plate/${idOf(coat1)}`, {
    noOfPlate: 1, colorCode: 'K', coatingPlateMachine: machine.machineName, designerName: designer.name, extraPlate: true, noOfExtraPlates: 1,
    extraPlateReason: 'Plate damaged in handling', extraPlateDate: day(), coatingPlateStatus: 'complete',
  });

  // Die drawing: reference and a revision; sent, the vendor replied (by email: the inbox poller's entries), the
  // designer asks for corrections (no vendor on it, no CC: no email goes out)
  const die1 = await stepOf(t, 'die-drawing', 'die-drawing', sheet1);
  await api.ok.put(`/die-drawing/${idOf(die1)}`, {
    reference: 'DD-PAR-1', designer: designer.id,
    correctionInformation: { correctionRequire: 'yes', information: [{ date: day(), designerName: designer.id, revisionNo: 1, reason: 'Tuck flap size' }], markAsFinalRevision: false },
  });
  await send(mongo.col('diedrawings'), idOf(die1), { n: 1, by: me, fileUrl: FILE('js1-die'), requirements: 'Crash lock bottom, 0.5 mm bleed', token: 'b2'.repeat(24), logAction: 'Sent to Vendor' });
  // Its emails went to nobody the designer's action would write to again (no vendor on it, no CC)
  await mongo.col('diedrawings').updateOne({ _id: new ObjectId(idOf(die1)) }, { $set: { emailRecipients: { sendToVendor: false, sendToManual: false, manualEmail: '' } } });
  await reply(mongo.col('diedrawings'), idOf(die1), { comments: 'Drawing attached', fileUrl: FILE('js1-die-v1'), from: `Ajanta Plates <${VENDOR_EMAIL}>` });
  await api.ok.post(`/die-drawing/${idOf(die1)}/designer-action`, { action: 'Need Corrections', comments: 'Tuck flap 2 mm longer' });

  // ---- Process steps of Job Sheet 2 ----
  // Printing plate deleted (with a reason), then made again and completed
  const plate2a = await stepOf(t, 'printing-plate', 'printing-plate', sheet2);
  await api.ok.delete(`/printing-plate/${idOf(plate2a)}`, { reason: 'Made for the wrong machine' });
  const plate2b = await stepOf(t, 'printing-plate', 'printing-plate', sheet2);
  await api.ok.put(`/printing-plate/${idOf(plate2b)}`, { noOfFrontPlate: 4, noOfBackPlate: 0, printingPlateMachine: 'Heidelberg SM 74', printingPlateStatus: 'complete' });

  // Coating plate cancelled while pending (with a reason)
  const coat2 = await stepOf(t, 'coating-plate', 'coating-plate', sheet2);
  await api.ok.put(`/coating-plate/cancel-pending/${idOf(coat2)}`, { reason: 'Client dropped the drip-off coating' });

  // Die drawing: sent, replied, approved by the designer (complete)
  const die2 = await stepOf(t, 'die-drawing', 'die-drawing', sheet2);
  await api.ok.put(`/die-drawing/${idOf(die2)}`, { reference: 'DD-PAR-2' });
  await send(mongo.col('diedrawings'), idOf(die2), { n: 1, by: me, fileUrl: FILE('js2-die'), requirements: '', token: 'c3'.repeat(24), logAction: 'Sent to Vendor' });
  await mongo.col('diedrawings').updateOne({ _id: new ObjectId(idOf(die2)) }, { $set: { emailRecipients: { sendToVendor: false, sendToManual: false, manualEmail: '' } } });
  await reply(mongo.col('diedrawings'), idOf(die2), { comments: 'Final drawing', fileUrl: '', from: VENDOR_EMAIL });
  await api.ok.post(`/die-drawing/${idOf(die2)}/designer-action`, { action: 'Approved', comments: 'Approved for die making' });

  // ---- Dispatches (the current app saves a challan dispatched at once: no drafts) ----
  const client = m.client.clientName;
  const line = (sob, extra) => ({ sobNo: sob.sobNo, productName: m.product.productName, batchNo: '', uom: 'PCS', source: 'From SOB', ...extra });
  const d1 = await api.ok.post('/dispatch', {
    challanNo: 'DC-1001', challanDate: day(-2), dispatchType: 'standard', client, poNo: a.sob.poNo, shipToAddress: 'Plot 12, Changodar, Ahmedabad',
    transporter: 'VRL Logistics', lrDocketNo: 'LR-55001', vehicleNo: 'gj01ab1234', eWayBillNo: '1234 5678 9012', boxesCount: 12, grossWeight: 85.5,
    lines: [line(a.sob, { ordered: 10000, produced: 10000, alreadyDisp: 0, balance: 4000, dispatchQty: 6000, status: 'Partial' })],
  });
  await api.ok.post('/dispatch', {
    challanNo: 'DC-1002', challanDate: day(-1), dispatchType: 'standard', client, poNo: `${a.sob.poNo}, ${b.sob.poNo}`, shipToAddress: 'Plot 12, Changodar, Ahmedabad',
    transporter: '-', lrDocketNo: '', vehicleNo: 'GJ01CD5678', eWayBillNo: '', boxesCount: 20, grossWeight: 140,
    lines: [
      line(a.sob, { ordered: 10000, produced: 10000, alreadyDisp: 6000, balance: 0, dispatchQty: 4000, status: 'Completed' }),
      line(b.sob, { ordered: 8000, produced: 8000, alreadyDisp: 0, balance: 200, dispatchQty: 8200, status: 'Completed (Extra)' }),
    ],
  });
  await api.ok.post('/dispatch', {
    challanNo: 'DC-1003', challanDate: day(0), client, poNo: 'PO-DSP-BATCH', vehicleNo: 'GJ18EF9012', boxesCount: 5, grossWeight: 30.25,
    lines: [
      line(sobC, { batchNo: 'B1', ordered: 3000, produced: null, alreadyDisp: 0, balance: 0, dispatchQty: 3000, status: 'Completed' }),
      line(sobC, { batchNo: 'B2', ordered: 2000, produced: null, alreadyDisp: 0, balance: 1500, dispatchQty: 500, status: 'Partial' }),
    ],
  });
  const d4 = await api.ok.post('/dispatch', {
    challanNo: 'DC-1004', challanDate: day(0), client, poNo: 'PO-DSP-BATCH', vehicleNo: 'GJ18EF9012', boxesCount: 2, grossWeight: 12,
    lines: [line(sobC, { batchNo: 'B2', ordered: 2000, produced: null, alreadyDisp: 500, balance: 1000, dispatchQty: 500, status: 'Partial' })],
  });
  await api.ok.delete(`/dispatch/${idOf(d4)}`);

  // ---- Shipping labels: one filled from a dispatched line, one typed, one deleted ----
  await api.ok.post('/shipping-label', {
    companyName: client, senderCompanyName: 'PARTHOFFSET', contact: '', productName: m.product.productName, packing: '100 Nos x 10 Bundle', quantity: '6000',
    nos: 100, bundle: 10, shipperDimension: '30 x 20 x 15 cm', netWt: '12.5 kgs', grossWt: '13 kgs', shippingAddress: d1.shipToAddress, deliveryAtType: 'office',
    billingAddress: 'Block no. 68/4, Nr. Gangotri Hotel,\nKhatraj Kalol Rd, Ta, Kalol, Gujarat 382722', totalBoxes: 6,
  });
  await api.ok.post('/shipping-label', {
    companyName: 'Typed Receiver Pvt Ltd', senderCompanyName: 'PARTHOFFSET', contact: 'B1', productName: 'Parity 500 mg Carton', packing: '100 Nos x 10 Bundle', quantity: '2500',
    nos: 100, bundle: 10, shippingAddress: 'Unit 4, Vatva GIDC, Ahmedabad', deliveryAtType: 'consignee', consigneeName: 'Typed Consignee', consigneeAddress: 'Vatva GIDC',
    consigneeGst: '24AAACP1234F1Z5', billingAddress: 'Block no. 68/4, Nr. Gangotri Hotel, Khatraj Kalol Rd, Kalol', totalBoxes: 3, partialShipperHandling: 'separate',
  });
  const gone = await api.post('/shipping-label', {
    companyName: client, productName: m.product.productName, packing: '50 Box', quantity: '50', shippingAddress: 'Ahmedabad', billingAddress: 'Kalol', totalBoxes: 1,
  });
  // The create answers with the label as its message (the current controller's ApiResponse(201, doc, text))
  const goneId = gone.body?.message?._id || gone.body?.data?._id;
  if (goneId) await api.ok.delete(`/shipping-label/${goneId}`);
  t.check('the third label is made and deleted', !!goneId, true);
  await mongo.close();
};
