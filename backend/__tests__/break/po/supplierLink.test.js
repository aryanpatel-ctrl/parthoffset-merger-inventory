/**
 * BREAK (PO, category 3): the supplier's public PO link (/vendor-po/api/:token). No login; the token is read through
 * the buyer's own "supplier link" route. Nothing is emailed (manual sends only).
 */
const crypto = require('crypto');
const P = require('./poKit');

const { k, okRes, poBody, newPo, sentPo, rawPo, act, send, receive, uniq, tokenOf, portal, day, expectConsistent, idOf } = P;
P.setup();

const freshPo = async () => sentPo(poBody({ supplier: k.sUnreg, lines: [[uniq('L glue'), 10, 5]] }));
const PoSupplierLink = () => require('../../../modules/inventory/models/poSupplierLink.model');

test('L1 bad tokens: malformed, random well-formed, operator in path, very long → 404 with the same message; nothing written', async () => {
  const po = await freshPo();
  const before = await rawPo(po);
  const random = crypto.randomBytes(32).toString('base64url');
  for (const t of ['abc', random, '%24ne', 'x'.repeat(5000), `${random}'`]) {
    // eslint-disable-next-line no-await-in-loop
    const r = await portal.page(encodeURIComponent(t));
    expect([r.status, r.body?.status]).toEqual([404, false]);
    // eslint-disable-next-line no-await-in-loop
    const c = await portal.confirm(encodeURIComponent(t), { confirmedDeliveryDate: day(3), revision: 0 });
    // No answer is taken any more (2026-10-28): refused either way, nothing written
    expect([404, 410]).toContain(c.status);
  }
  expect((await rawPo(po)).supplierResponse?.status).toBe(before.supplierResponse?.status);
});

test('L2 no answer is taken (owner decision 2026-10-28): confirm and decline on a live link → 410, nothing recorded', async () => {
  const po = await freshPo();
  const token = await tokenOf(po);
  const before = await rawPo(po);
  for (const r of await Promise.all([
    portal.confirm(token, { confirmedDeliveryDate: day(4), revision: 0, referenceNo: 'SO-1' }),
    portal.confirm(token, { confirmedDeliveryDate: day(4), revision: 0 }),
    portal.decline(token, { reason: 'changed our mind', revision: 0 }),
  ])) expect(r.status).toBe(410);
  const p = await rawPo(po);
  expect({ st: p.poStatus, resp: p.supplierResponse?.status || 'pending', ref: p.vendorReferenceNo || null, d: p.confirmedDeliveryDate || null })
    .toEqual({ st: 'sent_to_vendor', resp: before.supplierResponse?.status || 'pending', ref: null, d: null });
  expect((await portal.page(token)).body.data.state).toBe('open');
});

test('L7 on hold: page says on hold (never the internal reason); resumed → open again', async () => {
  const po = await freshPo();
  const token = await tokenOf(po);
  okRes(await act(po, 'hold', { reason: 'client payment pending SECRET-123' }));
  const page = await portal.page(token);
  expect(page.body.data.state).toBe('on_hold');
  expect(JSON.stringify(page.body)).not.toMatch(/SECRET-123/);
  expect((await rawPo(po)).poStatus).toBe('sent_to_vendor');
  okRes(await act(po, 'resume', {}));
  expect((await portal.page(token)).body.data.state).toBe('open');
});

test('L8 after cancel: the link stops working (404) for the page and the PDF', async () => {
  const po = await freshPo();
  const token = await tokenOf(po);
  okRes(await act(po, 'cancel', { reason: 'supplier backed out' }));
  expect((await portal.page(token)).status).toBe(404);
  expect((await portal.pdf(token)).status).toBe(404);
});

test('L9 a cancelled PO does not get a working supplier link back from "Supplier link" (P-12: the link stops for good)', async () => {
  const po = await freshPo();
  await tokenOf(po);
  okRes(await act(po, 'cancel', { reason: 'supplier backed out' }));
  const res = await k.A.get(`/inventory/purchase-order/${po._id}/supplier-link`);
  const active = await PoSupplierLink().countDocuments({ purchaseOrder: po._id, active: true });
  // Expected: refused, or at least no active link for a cancelled order
  expect({ status: res.status < 300 ? 'served' : 'refused', active }).toEqual({ status: 'refused', active: 0 });
});

test('L10 a fully received PO: link revoked; "Supplier link" must not hand out a working one again', async () => {
  const po = await freshPo();
  const token = await tokenOf(po);
  await receive(po, [[po.items[0], 10]]);
  expect((await portal.page(token)).status).toBe(404);
  await k.A.get(`/inventory/purchase-order/${po._id}/supplier-link`);
  expect(await PoSupplierLink().countDocuments({ purchaseOrder: po._id, active: true })).toBe(0);
});

test('L11 a draft PO has no supplier link; the link of PO A never acts on PO B', async () => {
  const draft = await newPo(poBody({ supplier: k.sUnreg, lines: [[uniq('L draft'), 1, 5]] }));
  const r = await k.A.get(`/inventory/purchase-order/${draft._id}/supplier-link`);
  expect(r.status).toBe(400);
  const a = await freshPo();
  const b = await freshPo();
  const ta = await tokenOf(a);
  expect((await portal.page(ta)).body.data.po.poNumber).toBe((await rawPo(a)).poNumber);
  expect((await portal.confirm(ta, { confirmedDeliveryDate: day(3), revision: 0, purchaseOrder: idOf(b), _id: idOf(b) })).status).toBe(410);
  expect([(await rawPo(a)).poStatus, (await rawPo(b)).poStatus]).toEqual(['sent_to_vendor', 'sent_to_vendor']);
  await expectConsistent('L11');
});

test('L12 the public page never shows other suppliers, the MR or internal remarks', async () => {
  const name = uniq('L private');
  const mr = await P.approvedMr([[name, 10]]);
  const po = await newPo(poBody({ supplier: k.sUnreg, mr, lines: [[name, 10, 5, 0]], remarks: 'INTERNAL-NOTE-77 negotiate harder' }));
  okRes(await send(po));
  const page = (await portal.page(await tokenOf(po))).body;
  const text = JSON.stringify(page);
  expect(text).not.toMatch(/INTERNAL-NOTE-77/);
  expect(text).not.toMatch(new RegExp(mr.requisitionNo));
});
