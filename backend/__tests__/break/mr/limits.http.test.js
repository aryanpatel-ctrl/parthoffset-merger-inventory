/**
 * BREAK 7: the MR's limits (2026-10-26 fixes): quantity cap, real dates, line count, text caps, known units,
 * the edit date rule, resubmit body shapes, and "fulfilled" within the 6-decimal precision.
 */
const db = require('../../helpers/db');
const { build, MR, day, idOf, models } = require('./setup');

beforeAll(db.connect);
afterAll(db.disconnect);
jest.setTimeout(5 * 60 * 1000);

let h;
beforeAll(async () => { h = await build(); });

const base = (extra = {}) => ({ origin: 'advance_purchase', purpose: { category: 'safety_stock' }, requestingDepartment: 'production', requiredDate: day(10), ...extra });
const line = (extra = {}) => ({ itemType: 'other', itemName: 'Limit gum', quantity: 5, unit: 'Nos', ...extra });

describe('create limits', () => {
  test('quantity 1,00,00,000 is accepted, one more is refused; quantities are kept to 6 decimals', async () => {
    expect((await h.R.post(MR, base({ items: [line({ quantity: 1e7 })] }))).status).toBe(201);
    expect((await h.R.post(MR, base({ items: [line({ quantity: 1e7 + 1 })] }))).status).toBe(400);
    const mr = await h.R.ok.post(MR, base({ items: [line({ quantity: 2.1234567891 })] }));
    expect((await h.raw(mr)).items[0].quantity).toBe(2.123457);
  });

  test('impossible / past dates refused; today (India) accepted', async () => {
    const before = await models.MaterialRequisition.countDocuments({});
    for (const requiredDate of ['2027-02-31', '2027-13-01', '2027-02-29', '2026-02-30T10:00:00Z', day(-1)]) {
      // eslint-disable-next-line no-await-in-loop
      const res = await h.R.post(MR, base({ requiredDate, items: [line()] }));
      expect({ requiredDate, status: res.status }).toEqual({ requiredDate, status: 400 });
    }
    expect(await models.MaterialRequisition.countDocuments({})).toBe(before);
    expect((await h.R.post(MR, base({ requiredDate: day(0), items: [line()] }))).status).toBe(201);
    expect((await h.R.post(MR, base({ requiredDate: '2028-02-29', items: [line()] }))).status).toBe(201);
  });

  test('500 lines accepted, 501 refused; remarks / specification over 2000 characters refused', async () => {
    const many = (n) => Array.from({ length: n }, (_, i) => line({ itemName: `Cap ${i}`, quantity: 1 }));
    expect((await h.R.post(MR, base({ items: many(501) }))).status).toBe(400);
    expect((await h.R.post(MR, base({ items: many(500) }))).status).toBe(201);
    expect((await h.R.post(MR, base({ remarks: 'x'.repeat(2001), items: [line()] }))).status).toBe(400);
    expect((await h.R.post(MR, base({ items: [line({ specification: 'x'.repeat(2001) })] }))).status).toBe(400);
    expect((await h.R.post(MR, base({ remarks: 'x'.repeat(2000), items: [line({ specification: 'y'.repeat(2000) })] }))).status).toBe(201);
  });

  test('units: aliases accepted and kept canonical (kgs, Nos); free text without an item master refused', async () => {
    const mr = await h.R.ok.post(MR, base({ items: [line({ unit: 'kgs' }), line({ itemName: 'Limit nos', unit: 'Nos' })] }));
    expect((await h.raw(mr)).items.map((l) => l.unit)).toEqual(['Kg', 'Pcs']);
    expect((await h.R.post(MR, base({ items: [line({ unit: 'Bundle' })] }))).status).toBe(400);
  });
});

describe('edit date rule', () => {
  test('a draft edit may keep its own older date but not change to a past date', async () => {
    const mr = await h.draftMr([['Date keep', 2]]);
    // An older MR: its date is already past (written directly, as an MR made earlier would have it)
    const old = new Date(`${day(-5)}T00:00:00.000Z`);
    await models.MaterialRequisition.updateOne({ _id: mr._id }, { $set: { requiredDate: old } });
    expect((await h.R.put(`${MR}/${mr._id}`, { remarks: 'kept', requiredDate: day(-5) })).status).toBe(200);
    expect((await h.R.put(`${MR}/${mr._id}`, { requiredDate: day(-2) })).status).toBe(400);
    expect((await h.R.put(`${MR}/${mr._id}`, { requiredDate: '2027-04-31' })).status).toBe(400);
    expect((await h.R.put(`${MR}/${mr._id}`, { requiredDate: day(3) })).status).toBe(200);
    // Line limits on edit too
    expect((await h.R.put(`${MR}/${mr._id}`, { items: [{ ...line(), quantity: 1e8 }] })).status).toBe(400);
  });
});

describe('resubmit body', () => {
  test('lines null / object / a line without action: 400; specification over 2000: 400', async () => {
    const m = await h.submittedMr([['Rb ok', 3], ['Rb no', 3]]);
    await h.decide(m, { 'Rb ok': { decision: 'approved' }, 'Rb no': { decision: 'rejected', reason: 'wrong size given' } });
    const fresh = await h.raw(m);
    const lid = idOf(fresh.items[1]._id);
    for (const body of [{ lines: null }, {}, { lines: [{ lineId: lid }] }, { lines: [{ lineId: lid, action: 'maybe' }] }, { lines: [{ lineId: lid, action: 'resubmit', specification: 's'.repeat(2001) }] }]) {
      // eslint-disable-next-line no-await-in-loop
      const res = await h.R.post(`${MR}/${m._id}/rejected-lines`, body);
      expect({ body: JSON.stringify(body).slice(0, 60), status: res.status }).toEqual({ body: JSON.stringify(body).slice(0, 60), status: 400 });
    }
    // A valid resubmit with a decimal quantity is kept to 6 decimals
    expect((await h.rejectedLines(m, { 'Rb no': { action: 'resubmit', quantity: '2.0000004' } })).status).toBe(200);
    expect((await h.raw(m)).items[1].quantity).toBe(2);
  });
});

describe('fulfilled within the 6-decimal precision', () => {
  test('a line of 1 issued in thirds (0.333333 × 3) is fulfilled; one short by more than that is not', () => {
    const mk = (issued, quantity = 1) => new models.MaterialRequisition({
      requisitionNo: 'MR-X', mrStatus: 'partially_fulfilled', approvedAt: new Date(), requiredDate: new Date(),
      items: [{ itemType: 'other', itemName: 'Thirds', quantity, unit: 'Pcs', issuedQty: issued, review: { decision: 'approved', askedQty: quantity } }],
    });
    const thirds = mk(0.333333 * 3);
    thirds.refreshFulfillmentStatus();
    expect(thirds.mrStatus).toBe('fulfilled');
    const big = mk(333.333333 * 3, 1000);
    big.refreshFulfillmentStatus();
    expect(big.mrStatus).toBe('fulfilled');
    const short = mk(0.99);
    short.refreshFulfillmentStatus();
    expect(short.mrStatus).toBe('partially_fulfilled');
  });
});
