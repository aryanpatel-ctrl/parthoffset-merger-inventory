/**
 * The data move's round-2 scenario, through the CURRENT APP's own routes (as its screens call them): what the parity kit
 * has none of, for the platform's S3 / S5a / S5b documents. It makes:
 *   settings: over-receipt tolerance, batch required (the stock adjustment approval threshold left at its default)
 *   a sent PO revised and sent again (its earlier version kept), a gate entry and a GRN naming it, QC recorded while the
 *   PO was on hold (qc_passed, not posted), a second gate entry sent back at the gate
 *   a GRN with goods rejected → return → debit note → the supplier's dispute
 *   stock transfers (one submitted, one draft), a material issue slip on the job MR with a return to stock
 *   MR lines taken back (send undone) and sent back to Review, an advance MR draft deleted, one cancelled and amended
 *   the Job Card's stock check (shortfall), a pending quantity set to 0 on a Job Sheet planned short of its order
 * Every address is one of the owner's two (+tag forms).
 */
import { idOf, rowsOf } from '../../../../parity/lib/client.js';
import { adjust, day, getMr, INKS, inkStock, lineId, masters, mrPath, PAPER, paperStock } from '../../../../parity/scenarios/inventory/_setup.js';
import { decideReturn, grnBody, grnPath, postIfChecked, prPath, recordQc, returnOfGrn, sendReturn, sendToQc } from '../../../../parity/scenarios/inventory/_receiving.js';
import { paperPoSent } from '../../../../parity/scenarios/inventory/_receiving.js';
import { jobSheetOf, orderToArtWork } from '../../../../parity/scenarios/orderFlow/_chain.js';

export const title = 'Data move round 2: gate entries, QC recorded unposted, PO revision, debit note dispute, transfers, issue slips, MR take-back, deletions, amendments, stock check, Set to 0';

const must = async (what, p) => {
  const res = await p;
  if (res.status >= 400 || res.body?.status === false) throw new Error(`${what} → ${res.status}: ${res.body?.message} ${JSON.stringify(res.body?.errors ?? '')}`);
  return res.body?.data;
};

export async function run(t) {
  const { api, approver } = t;
  // Settings, as the Inventory Settings screen saves them (the adjustment threshold left unset: the current app's 10,000)
  await must('settings defaults', api.post('/inventory/settings/seed-defaults'));
  for (const [key, value] of [['over_receipt_tolerance_percent', 5], ['require_batch_number', true]]) {
    await must(`setting ${key}`, api.put(`/inventory/settings/${key}`, { value }));
  }
  const m = await masters(t);

  // MR → RFQ → review → PO sent (bought before there is stock); the PO revised and sent again
  const { mr, po } = await paperPoSent(t, m);
  await adjust(t, [paperStock(m, 5000, 'OPEN-P1'), inkStock(m, INKS[0], 10, 'OPEN-C1')]);
  await must('PO revise', api.post(`/inventory/purchase-order/${idOf(po)}/revise`, { reason: 'delivery date moved by the supplier' }));
  const revised = await api.ok.get(`/inventory/purchase-order/${idOf(po)}`);
  await must('PO revision edited', api.put(`/inventory/purchase-order/${idOf(po)}`, { expectedDeliveryDate: day(12), __v: revised.__v }));
  await api.post(`/inventory/purchase-order/${idOf(po)}/submit`);
  await must('PO revision sent', api.post(`/inventory/purchase-order/${idOf(po)}/send-to-vendor`, { sendVia: 'manual' }));
  const poNow = await api.ok.get(`/inventory/purchase-order/${idOf(po)}`);
  const poLine = poNow.items[0];

  // Gate entries: one received by a GRN, one sent back at the gate
  const ge = await must('gate entry', api.post('/inventory/gate-entries', { purchaseOrder: idOf(po), gateInAt: new Date().toISOString(), vehicleNumber: 'GJ01AB1234', challanNumber: 'GE-CH-1', items: [{ poItemId: idOf(poLine), itemName: PAPER, unit: 'Ream', challanQty: 1 }] }));
  const ge2 = await must('gate entry 2', api.post('/inventory/gate-entries', { purchaseOrder: idOf(po), gateInAt: new Date().toISOString(), vehicleNumber: 'GJ01AB9999', challanNumber: 'GE-CH-2', items: [{ poItemId: idOf(poLine), itemName: PAPER, unit: 'Ream', challanQty: 1 }] }));
  await must('gate entry sent back', api.post(`/inventory/gate-entries/${idOf(ge2)}/return`, { reason: 'wrong paper on the lorry' }));
  // GRN 1 from the gate entry; its QC recorded while the PO is on hold: QC passed, not posted
  const grn1 = await must('GRN 1', api.post('/inventory/grn', { ...grnBody(m, po, 1, { batch: 'MILL-G1' }), gateEntry: idOf(ge) }));
  await must('GRN 1 to QC', sendToQc(t, grn1));
  await must('PO hold', api.post(`/inventory/purchase-order/${idOf(po)}/hold`, { reason: 'client payment pending' }));
  await must('GRN 1 QC', recordQc(t, grn1, 1, 0));
  await must('PO resume', api.post(`/inventory/purchase-order/${idOf(po)}/resume`, { reason: 'payment received' }));
  // GRN 2: half rejected → return → debit note → the supplier disputes it
  const grn2 = await must('GRN 2', api.post('/inventory/grn', grnBody(m, po, 1, { batch: 'MILL-G2' })));
  await must('GRN 2 to QC', sendToQc(t, grn2));
  await must('GRN 2 QC', recordQc(t, grn2, 0.6, 0.4));
  await postIfChecked(t, grn2);
  const pr = await returnOfGrn(t, grn2);
  await must('return sent', sendReturn(t, pr));
  await must('debit note decision', decideReturn(t, pr, 'debit_note'));
  const prDoc = await api.ok.get(prPath(pr));
  await must('debit note dispute', api.post(`/inventory/debit-note/${idOf(prDoc.debitNote)}/dispute`, { reason: 'the supplier says the sheets were fine' }));

  // Stock transfers from the opening stock: one submitted, one left as a draft
  const binB = await must('location B', api.post('/inventory/locations', { warehouse: 'Parity Store', zone: 'B', rack: '1', locationCode: 'PAR-B1', locationType: 'warehouse' }));
  const stock = rowsOf(await api.ok.get('/inventory/stock?limit=100')).find((s) => s.batchNumber === 'OPEN-P1');
  if (!stock) throw new Error('no stock row OPEN-P1');
  const trf = await must('transfer', api.post('/inventory/stock-transfers', { purpose: 'transfer', fromLocation: idOf(m.store), toLocation: idOf(binB), transferDate: day(0), reason: 'move to rack B', items: [{ inventoryStock: idOf(stock), quantity: 300 }] }));
  await must('transfer submit', api.post(`/inventory/stock-transfers/${idOf(trf)}/submit`));
  await must('transfer draft', api.post('/inventory/stock-transfers', { purpose: 'transfer', fromLocation: idOf(m.store), toLocation: idOf(binB), transferDate: day(0), items: [{ inventoryStock: idOf(stock), quantity: 100 }] }));

  // A material issue slip on the job MR's paper line, issued, then part returned to stock
  const mrDoc = await getMr(t, mr);
  const paperLine = mrDoc.items.find((l) => l.itemName === PAPER);
  const mi = await must('issue slip', api.post('/inventory/material-issue', {
    materialRequisition: idOf(mr), issueDate: day(0), issuedTo: t.session.user.id,
    items: [{ itemType: 'paper', item: idOf(m.paper), itemModel: 'Paper', itemName: PAPER, requestedQty: 200, issuedQty: 200, unit: 'Sheets', mrItemIndex: 0, mrItemId: idOf(paperLine) }],
  }));
  await must('issue', api.post(`/inventory/material-issue/${idOf(mi)}/issue`));
  await must('issue return', api.post(`/inventory/material-issue/${idOf(mi)}/return`, { returnDate: day(0), returnReason: 'not needed for the job', items: [{ itemIndex: 0, returnedQty: 50 }] }));

  // MR lines one stage back: an ink line's send undone, another sent back to Review
  const inks = mrDoc.items.filter((l) => l.itemType === 'ink');
  await must('undo send', approver.post(`${mrPath(mr)}/undo-send`, { lineIds: [idOf(inks[0])], reason: 'buy it later' }));
  await must('send back', api.post(`${mrPath(mr)}/send-back`, { lineIds: [idOf(inks[1])], reason: 'check the shade again' }));

  // Advance MRs: one draft deleted, one cancelled and amended into a new draft
  const advance = (name) => ({ requiredDate: day(10), purpose: { category: 'safety_stock', text: 'keep some in stock' }, requestingDepartment: 'Store', items: [{ itemType: 'ink', item: idOf(m.ink[name]), itemModel: 'InkAndChemical', itemName: name, quantity: 2, unit: 'Kg' }] });
  const del = await must('advance MR', api.post('/inventory/material-requisition', advance(INKS[3])));
  await must('delete MR draft', api.delete(mrPath(del), { reason: 'raised twice' }));
  const can = await must('advance MR 2', api.post('/inventory/material-requisition', advance(INKS[2])));
  await must('cancel MR', api.post(`${mrPath(can)}/cancel`, { reason: 'wrong quantity asked' }));
  await must('amend MR', api.post(`${mrPath(can)}/amend`));

  // The Job Card's stock check, as the Job Card screen records it
  await must('stock check', api.put(`/job-card-generate/${idOf(mrDoc.jobCard)}/verify-stock`, { jobCardStatus: 'stock_shortfall', stockRemarks: 'short of paper for the second run', shortfallItems: [{ itemType: 'paper', item: idOf(m.paper), itemModel: 'Paper', itemName: PAPER, required: 2000, available: 1500, shortfall: 500, unit: 'Sheets' }] }));

  // A Job Sheet planned short of its order, its pending quantity set to 0 on the Pending Qty report
  const o = await orderToArtWork(t, m, { quantity: 12000 });
  const sheet = await jobSheetOf(t, m, [o], { quantity: 10000 });
  await must('set to 0', api.post('/report-pending-qty/set-pending-zero', {
    jobSheetId: idOf(sheet), sobNo: o.sob.sobNo, artWorkNo: o.artWork.artWorkNumber ?? '', batchName: '-',
    setToZeroReason: 'Other', setToZeroReasonText: 'client agreed to take 10000', setToZeroDisplayReason: 'Other: client agreed to take 10000', previousPendingQty: 2000,
  }));
  void lineId;
}
