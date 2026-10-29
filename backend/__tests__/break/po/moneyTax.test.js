/**
 * BREAK (PO, category 4): money and GST. Every figure is computed by the server; absurd inputs are refused.
 */
const P = require('./poKit');

const { k, refused, okRes, poBody, newPo, getPo, act, send, uniq, r2, idOf, saveSetting } = P;
const RateContract = require('../../../modules/inventory/models/rateContract.model');
P.setup();

const create = (body) => k.A.post('/inventory/purchase-order', body);
const sums = (p) => ({
  taxable: r2(p.items.reduce((t, l) => t + (l.taxableAmount || 0), 0)),
  cgst: r2(p.items.reduce((t, l) => t + (l.cgstAmount || 0), 0)),
  sgst: r2(p.items.reduce((t, l) => t + (l.sgstAmount || 0), 0)),
  igst: r2(p.items.reduce((t, l) => t + (l.igstAmount || 0), 0)),
});

test('M1 rate 0: draft saves, submit and send refused (no number); negative rate refused at the door', async () => {
  const po = await newPo(poBody({ supplier: k.sUnreg, lines: [[uniq('M1 free'), 5, 0]] }));
  const c0 = await P.counter();
  refused(await act(po, 'submit'), /rate|₹0/);
  refused(await send(po), /rate|₹0/);
  expect(await P.counter()).toBe(c0);
  refused(await create(poBody({ supplier: k.sUnreg, lines: [[uniq('M1 neg'), 5, -1]] })), /Rate cannot be negative/);
  refused(await create(poBody({ supplier: k.sUnreg, lines: [[uniq('M1 negq'), -5, 1]] })), /positive/);
  refused(await create(poBody({ supplier: k.sUnreg, lines: [[uniq('M1 zeroq'), 0, 1]] })), /positive/);
});

test('M2 absurd amounts (rate 1e9 × qty 1e9 = 10^18 rupees) are refused, not stored with lost paise', async () => {
  const res = await create(poBody({ supplier: k.sLocal, lines: [[uniq('M2 huge'), 1e9, 1e9]] }));
  expect(res.status).toBeGreaterThanOrEqual(400);
  expect(res.status).toBeLessThan(500);
});

test('M3 rate 1e8 (the highest allowed) on one unit: the figures still add up to the paisa (CGST = SGST = 9%); above it refused', async () => {
  const p = await getPo(await newPo(poBody({ supplier: k.sLocal, lines: [[uniq('M3 machine'), 1, 1e8]] })));
  expect({ taxable: p.taxableAmount, cgst: p.cgstAmount, sgst: p.sgstAmount, total: p.totalAmount }).toEqual({ taxable: 1e8, cgst: 9e6, sgst: 9e6, total: 1.18e8 });
  refused(await create(poBody({ supplier: k.sLocal, lines: [[uniq('M3 too dear'), 1, 1e8 + 1]] })), /Rate cannot be more than/);
  refused(await create(poBody({ supplier: k.sLocal, lines: [[uniq('M3 too many'), 1e7 + 1, 1]] })), /Quantity cannot be more than/);
});

test('M4 GST 7% (not an allowed rate) refused on create and on edit; 18% intra-state → 9 + 9; inter-state → IGST 18', async () => {
  refused(await create(poBody({ supplier: k.sLocal, lines: [[uniq('M4 bad'), 1, 100, null, { gstPercent: 7 }]] })), /GST 7% is not an allowed rate/);
  const po = await newPo(poBody({ supplier: k.sLocal, lines: [[uniq('M4 ok'), 2, 50]] }));
  refused(await k.A.put(`/inventory/purchase-order/${po._id}`, { items: [P.lineBody(po.items[0], { gstPercent: 7 })] }), /not an allowed rate/);
  const local = await getPo(po);
  expect({ c: local.cgstAmount, s: local.sgstAmount, i: local.igstAmount, t: local.totalAmount, inter: local.isInterState }).toEqual({ c: 9, s: 9, i: 0, t: 118, inter: false });
  const inter = await getPo(await newPo(poBody({ supplier: k.sInter, lines: [[uniq('M4 inter'), 2, 50]] })));
  expect({ c: inter.cgstAmount, s: inter.sgstAmount, i: inter.igstAmount, t: inter.totalAmount, inter: inter.isInterState }).toEqual({ c: 0, s: 0, i: 18, t: 118, inter: true });
});

test('M5 discount > 100% (line and PO) refused; negative charges refused; charges above 1e9 refused', async () => {
  refused(await create(poBody({ supplier: k.sLocal, lines: [[uniq('M5 a'), 1, 100, null, { discountPercent: 101 }]] })), /Discount cannot exceed 100/);
  refused(await create(poBody({ supplier: k.sLocal, discountPercent: 150, lines: [[uniq('M5 b'), 1, 100]] })), /less than or equal to 100|cannot exceed/);
  refused(await create(poBody({ supplier: k.sLocal, freightCharges: -10, lines: [[uniq('M5 c'), 1, 100]] })), /cannot be negative/);
  refused(await create(poBody({ supplier: k.sLocal, packingCharges: -0.01, lines: [[uniq('M5 d'), 1, 100]] })), /cannot be negative/);
  refused(await create(poBody({ supplier: k.sLocal, otherCharges: 2e9, lines: [[uniq('M5 e'), 1, 100]] })), /less than or equal/);
  refused(await create(poBody({ supplier: k.sLocal, lines: [[uniq('M5 f'), 1, 100, null, { discountPercent: -5 }]] })), /greater than or equal|negative/);
});

test('M6 unregistered and composition suppliers: 0 GST on every line whatever is typed', async () => {
  for (const s of [k.sUnreg, k.sComp]) {
    // eslint-disable-next-line no-await-in-loop
    const p = await getPo(await newPo(poBody({ supplier: s, lines: [[uniq('M6 a'), 3, 10, null, { gstPercent: 28 }], [uniq('M6 b'), 1, 7, null, { gstPercent: 18 }]] })));
    expect({ gst: p.totalGstAmount, rates: p.items.map((l) => l.gstPercent), total: p.totalAmount }).toEqual({ gst: 0, rates: [0, 0], total: 37 });
  }
});

test('M7 a registered supplier with no GSTIN and no state: refused (cannot decide CGST/SGST vs IGST)', async () => {
  const blind = await P.Supplier.create({ supplierName: uniq('M7 Nowhere Mill'), gstRegistrationType: 'registered', status: 1 });
  refused(await create(poBody({ supplier: blind, lines: [[uniq('M7 x'), 1, 10]] })), /no state and no GSTIN/);
});

test('M8 a malformed supplier GSTIN typed on the PO is refused (it would be printed on the order)', async () => {
  const res = await create(poBody({ supplier: k.sLocal, supplierGstNo: 'NOT-A-GSTIN', lines: [[uniq('M8 x'), 1, 10]] }));
  expect(res.status).toBe(400);
});

test('M9 a GSTIN of another state typed on the PO for a Gujarat supplier with a Gujarat GSTIN: refused, not silently taxed as IGST', async () => {
  const res = await create(poBody({ supplier: k.sLocal, supplierGstNo: '27ZZZZZ9999Z1Z5', lines: [[uniq('M9 x'), 1, 100]] }));
  refused(res, /not the GSTIN of/);
  // On an edit too; the master's own GSTIN (typed in small letters) is fine
  const po = await newPo(poBody({ supplier: k.sLocal, supplierGstNo: k.sLocal.gstNo.toLowerCase(), lines: [[uniq('M9 y'), 1, 100]] }));
  expect(po.supplierGstNo).toBe(k.sLocal.gstNo);
  refused(await k.A.put(`/inventory/purchase-order/${po._id}`, { supplierGstNo: '27ZZZZZ9999Z1Z5' }), /not the GSTIN of/);
  // A supplier with no GSTIN on the master may get a well-formed one typed on the PO
  const bare = await P.Supplier.create({ supplierName: uniq('M9 Bare Mill'), gstRegistrationType: 'registered', state: 'Gujarat', status: 1 });
  refused(await create(poBody({ supplier: bare, supplierGstNo: '24ABC', lines: [[uniq('M9 z'), 1, 100]] })), /not valid/);
  expect(okRes(await create(poBody({ supplier: bare, supplierGstNo: '24EEEEE0000E1Z5', lines: [[uniq('M9 w'), 1, 100]] }))).supplierGstNo).toBe('24EEEEE0000E1Z5');
  if (res.status < 300) {
    const p = await getPo(res.body.data);
    // Accepted: the tax follows a GSTIN that is not the supplier's in the master
    expect({ gstin: p.supplierGstNo, igst: p.igstAmount }).toEqual({ gstin: k.sLocal.gstNo, igst: 0 });
  }
});

test('M10 3-decimal quantities × odd rates: lines rounded to paise, document = Σ lines, total = taxable + GST + charges', async () => {
  const lines = [[uniq('M10 a'), 3.333, 7.77], [uniq('M10 b'), 0.001, 999.99], [uniq('M10 c'), 12.345, 0.33, null, { gstPercent: 12 }], [uniq('M10 d'), 7.777, 13.13, null, { gstPercent: 5, discountPercent: 3.3 }]];
  for (const s of [k.sLocal, k.sInter]) {
    // eslint-disable-next-line no-await-in-loop
    const p = await getPo(await newPo(poBody({ supplier: s, freightCharges: 10.01, discountPercent: 1.5, lines })));
    const sum = sums(p);
    expect(sum).toEqual({ taxable: p.taxableAmount, cgst: p.cgstAmount, sgst: p.sgstAmount, igst: p.igstAmount });
    expect(r2(p.taxableAmount + p.cgstAmount + p.sgstAmount + p.igstAmount + p.chargesAmount)).toBe(p.totalAmount);
    expect(r2(p.cgstAmount + p.sgstAmount + p.igstAmount)).toBe(p.totalGstAmount);
    // Paise only on every stored line figure
    p.items.forEach((l) => ['taxableAmount', 'amount', 'cgstAmount', 'sgstAmount', 'igstAmount'].forEach((f) => expect({ f, ok: Math.abs((l[f] || 0) * 100 - Math.round((l[f] || 0) * 100)) < 1e-6 }).toEqual({ f, ok: true })));
    if (s === k.sLocal) expect(p.cgstAmount).toBe(p.sgstAmount);
  }
});

test('M11 money sent by the client (totals, line amounts, GST amounts) is ignored: the server recomputes', async () => {
  const body = poBody({ supplier: k.sLocal, lines: [[uniq('M11 x'), 10, 10, null, { cgstAmount: 999, sgstAmount: 999, igstAmount: 999 }]] });
  const p = await getPo(await newPo({ ...body, totalAmount: 1, subtotal: 1, taxableAmount: 1, cgstAmount: 0 }));
  expect({ taxable: p.taxableAmount, cgst: p.cgstAmount, sgst: p.sgstAmount, igst: p.igstAmount, total: p.totalAmount }).toEqual({ taxable: 100, cgst: 9, sgst: 9, igst: 0, total: 118 });
});

const contract = async (over = {}) => RateContract.create({
  contractNumber: uniq('RC-BRK'), supplier: k.sTwo._id, validFrom: new Date(Date.now() - 864e5), validTo: new Date(Date.now() + 30 * 864e5),
  contractStatus: 'active', docstatus: 1, items: [{ itemType: 'other', itemName: over.itemName, unit: 'Kg', rate: 9.25, gstPercent: 5, maxQty: over.maxQty || 0 }], ...over.extra,
});

test('M12 rate contract named on the line: its rate and GST win over what is typed; quantity above the contract balance refused', async () => {
  const name = uniq('M12 contract glue');
  const c = await contract({ itemName: name, maxQty: 100 });
  const p = await getPo(await newPo(poBody({ supplier: k.sTwo, lines: [[name, 40, 50, null, { gstPercent: 18, rateContract: idOf(c), rateContractLineId: idOf(c.items[0]._id) }]] })));
  expect({ rate: p.items[0].rate, gst: p.items[0].gstPercent }).toEqual({ rate: 9.25, gst: 5 });
  refused(await create(poBody({ supplier: k.sTwo, lines: [[name, 61, 9.25, null, { gstPercent: 5, rateContract: idOf(c), rateContractLineId: idOf(c.items[0]._id) }]] })), /left of 100/);
  // Editing the draft cannot override the contract rate either
  okRes(await k.A.put(`/inventory/purchase-order/${p._id}`, { items: [P.lineBody(p.items[0], { rate: 99, rateContract: idOf(c), rateContractLineId: idOf(c.items[0]._id) })] }));
  expect((await getPo(p)).items[0].rate).toBe(9.25);
  // Another supplier cannot use the contract
  refused(await create(poBody({ supplier: k.sLocal, lines: [[name, 1, 9.25, null, { gstPercent: 5, rateContract: idOf(c), rateContractLineId: idOf(c.items[0]._id) }]] })), /another supplier/);
});

test('M13 rate contract NOT named on the line: an item on an active contract with this supplier is still ordered at the contract rate', async () => {
  const name = uniq('M13 contract board');
  await contract({ itemName: name });
  const p = await getPo(await newPo(poBody({ supplier: k.sTwo, lines: [[name, 10, 50, null, { gstPercent: 18 }]] })));
  expect({ rate: p.items[0].rate, contract: !!p.items[0].rateContract }).toEqual({ rate: 9.25, contract: true });
});

test('M14 expired / closed contract refused', async () => {
  const name = uniq('M14 old');
  const old = await contract({ itemName: name, extra: { validFrom: new Date(Date.now() - 60 * 864e5), validTo: new Date(Date.now() - 10 * 864e5) } });
  refused(await create(poBody({ supplier: k.sTwo, lines: [[name, 1, 9.25, null, { gstPercent: 5, rateContract: idOf(old) }]] })), /cannot be used today/);
  const closed = await contract({ itemName: name, extra: { contractStatus: 'closed' } });
  refused(await create(poBody({ supplier: k.sTwo, lines: [[name, 1, 9.25, null, { gstPercent: 5, rateContract: idOf(closed) }]] })), /only an active contract/);
});

test('M15 MOQ and pack size of the supplier: below MOQ / not whole packs refused on create, edit and revision', async () => {
  const name = uniq('M15 packed ink');
  okRes(await k.A.post('/inventory/supplier-terms/items', { supplier: idOf(k.sLocal), itemType: 'other', itemName: name, uom: 'Kg', moq: 50, packSize: 25 }));
  refused(await create(poBody({ supplier: k.sLocal, lines: [[name, 40, 10]] })), /minimum order is 50/);
  refused(await create(poBody({ supplier: k.sLocal, lines: [[name, 60, 10]] })), /packs of 25/);
  const po = await newPo(poBody({ supplier: k.sLocal, lines: [[name, 75, 10]] }));
  refused(await k.A.put(`/inventory/purchase-order/${po._id}`, { items: [P.lineBody(po.items[0], { quantity: 80 })] }), /packs of 25/);
  okRes(await send(po));
  okRes(await act(po, 'revise', { reason: 'mill asked for a change' }));
  const p = await getPo(po);
  refused(await k.A.put(`/inventory/purchase-order/${po._id}`, { items: [P.lineBody(p.items[0], { quantity: 30 })] }), /minimum order|packs of 25/);
  // The same unit written differently, or a smaller unit, does not slip under the MOQ
  refused(await create(poBody({ supplier: k.sLocal, lines: [[name, 40, 10, null, { unit: 'KG' }]] })), /minimum order/);
  refused(await create(poBody({ supplier: k.sLocal, lines: [[name, 40000, 0.01, null, { unit: 'g' }]] })), /minimum order|unit/i);
});

test('M16 round-off setting on: whole-rupee GST, and the document still equals Σ lines', async () => {
  await saveSetting('round_off_gst_values', true);
  try {
    const p = await getPo(await newPo(poBody({ supplier: k.sLocal, lines: [[uniq('M16 a'), 3, 10.11], [uniq('M16 b'), 7, 33.33, null, { gstPercent: 12 }]] })));
    expect(Number.isInteger(p.cgstAmount) && Number.isInteger(p.sgstAmount)).toBe(true);
    expect(r2(p.taxableAmount + p.totalGstAmount + p.chargesAmount)).toBe(p.totalAmount);
  } finally {
    await saveSetting('round_off_gst_values', false);
  }
});
