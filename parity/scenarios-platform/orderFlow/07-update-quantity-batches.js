/**
 * Problem 6 on the platform: Update Quantity with batches that no longer add up. Owner decision: an order's batches
 * always add up to its quantity, so 100 → 16,000 with batches 50 + 50 left as they are is refused.
 */
import { masters, takeOrder, processOf, answer } from './_chain.js';

export const title = 'Update Quantity 100 → 16,000 with batches 50 + 50 left as they are';

export const run = async (t) => {
  const m = await masters(t);
  // The batch window's months (the 1st of the month), manufactured this month, expiring in 23 months
  const ym = (n) => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1)).toISOString().slice(0, 10); };
  const order = await takeOrder(t, m, {
    poNo: 'PO-BATCH', quantity: 100, artworkKind: 'new', artworkNumber: 'AW-BATCH', batchRequired: true, batchMode: 'manual',
    batches: [{ name: 'B1', quantity: 50, mfgDate: ym(0), expDate: ym(23), duration: '24' }, { name: 'B2', quantity: 50, mfgDate: ym(0), expDate: ym(23), duration: '24' }],
  });
  const { sob } = await t.api.ok.post(`/orders-received/${order.id}/complete`);
  // The platform completes an SOB only once its process is said
  await t.api.ok.patch(`/sales-order-bookings/${sob.id}`, processOf());
  await t.api.ok.post(`/sales-order-bookings/${sob.id}/complete`);

  const res = await t.api.post(`/sales-order-bookings/${sob.id}/update-quantity`, { quantity: 16000, batches: [], reason: 'Client Change Request' });
  const after = await t.api.ok.get(`/sales-order-bookings/${sob.id}`);
  const orderAfter = await t.api.ok.get(`/orders-received/${order.id}`);
  const sum = (bs) => (bs || []).reduce((s, b) => s + Number(b.quantity || 0), 0);
  t.fact('updateQuantity', {
    ...answer(res), sobTotal: after.order.quantity, sobBatches: sum(after.order.batches), orderTotal: orderAfter.quantity, orderBatches: sum(orderAfter.batches),
  });
};
