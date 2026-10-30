/**
 * Problem 6 (open): Update Quantity does not check the new total against the batches. Today's behaviour (facts).
 */
import { idOf, rowsOf } from '../../lib/client.js';
import { masters, answer } from './_chain.js';

export const title = 'Update Quantity 100 → 16,000 with batches 50 + 50 left as they are';

export const run = async (t) => {
  const m = await masters(t);
  // The batch window sends the 1st of the month (UTC) as the date
  const ym = (n) => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1)).toISOString(); };
  const created = await t.api.ok.post('/order-received', {
    date: new Date(Date.now() - 60e3).toISOString(), poDate: new Date(Date.now() - 864e5).toISOString(), orderMode: idOf(m.orderMode),
    client: idOf(m.client), product: idOf(m.product), products: [idOf(m.product)], category: idOf(m.category), paperType: idOf(m.paperType),
    poNo: 'PO-BATCH', gsm: 300, totalQuantity: 100, deliveryAt: 'office', deliveryAtAddress: 'Ahmedabad', artWork: 'new', artWorkNumber: 'AW-BATCH',
    isBatchRequired: 'true', batchCreationMode: 'manual', noOfBatches: 2,
    batches: [{ batchName: 'B1', qty: 50, mfgDate: ym(0), expDate: ym(23), duration: '24' }, { batchName: 'B2', qty: 50, mfgDate: ym(0), expDate: ym(23), duration: '24' }],
  });
  const order = created?.allCreated ? created.allCreated[0] : (Array.isArray(created) ? created[0] : created);
  await t.api.ok.patch(`/order-received/${idOf(order)}`, { orderReceivedStatus: 'complete' });
  const sobRes = await t.api.ok.get(`/sales-order-booking/by-order/${idOf(order)}`);
  const sob = rowsOf(sobRes)[0] || sobRes;
  await t.api.ok.patch(`/sales-order-booking/${idOf(sob)}`, { salesOrderBookingStatus: 'complete' });

  const res = await t.api.put(`/sales-order-booking/${idOf(sob)}/update-quantity`, { newQuantity: 16000, batches: [], reason: 'Client Change Request', remark: 'parity' });
  const after = await t.api.ok.get(`/sales-order-booking/${idOf(sob)}`);
  const orderAfter = await t.api.ok.get(`/order-received/${idOf(order)}`);
  const sum = (bs) => (bs || []).reduce((s, b) => s + Number(b.qty || 0), 0);
  t.fact('updateQuantity', {
    ...answer(res), sobTotal: after.totalQuantity, sobBatches: sum(after.batches), orderTotal: orderAfter.totalQuantity, orderBatches: sum(orderAfter.batches),
  });
};
