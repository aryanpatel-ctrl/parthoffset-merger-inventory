/**
 * Create PO on the RFQ list (user decision 2026-10-25; review fix 2026-10-29): the button first shows the draft unsaved
 * (POST /purchase-order/from-mr/preview, which answers with a fingerprint) and Confirm posts /purchase-order/from-mr
 * with that fingerprint as `expected`. A Confirm without it is refused (400 "Open the draft … first"), one whose draft
 * changed since the preview is refused 409. Business refusals (not approved, nothing left to buy, no supplier) are
 * checked before the fingerprint, so they answer the same with or without it.
 *
 *   const { fromMrConfirmed, fromMrConfirmedOk } = require('../helpers/poFromMr');
 *   const res = await fromMrConfirmed(A, { materialRequisition: idOf(mr), itemType: 'other' });   // → { status, body }
 *   const po = await fromMrConfirmedOk(A, { materialRequisition: idOf(mr) });                     // → the draft PO
 */
const PREVIEW = '/inventory/purchase-order/from-mr/preview';
const CONFIRM = '/inventory/purchase-order/from-mr';

/** The preview (nothing saved): { status, body }, body.data = { po, supplierName, supplierReason, fingerprint } */
const previewFromMr = (client, body) => client.post(PREVIEW, body);

/** Confirm of a draft that was shown, with the preview's fingerprint: { status, body } */
const confirmFromMr = (client, body, expected) => client.post(CONFIRM, { ...body, expected });

/**
 * One Create PO click and its Confirm: the preview, then Confirm with its fingerprint → the Confirm's answer. When the
 * preview itself is refused (not approved, nothing left to buy, no supplier …) the app never offers Confirm: the
 * preview's refusal is returned.
 */
const fromMrConfirmed = async (client, body) => {
  const shown = await previewFromMr(client, body);
  if (shown.status !== 200 || !shown.body?.data?.fingerprint) return shown;
  return confirmFromMr(client, body, shown.body.data.fingerprint);
};

/** As fromMrConfirmed through client.ok (a refusal fails the test with the server's message): the draft PO */
const fromMrConfirmedOk = async (client, body) => {
  const { fingerprint } = await client.ok.post(PREVIEW, body);
  return client.ok.post(CONFIRM, { ...body, expected: fingerprint });
};

module.exports = { PREVIEW, CONFIRM, previewFromMr, confirmFromMr, fromMrConfirmed, fromMrConfirmedOk };
