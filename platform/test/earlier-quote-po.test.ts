/**
 * A PO straight from an earlier quote (owner decision 2026-10-31; the current app's "Create PO from the earlier
 * quotes"), on the database: for what an MR line still needs, a draft PO from one of its earlier quotes without a new
 * RFQ: the line's own (after its PO was cancelled), a re-order's original line (never the debit-noted supplier's), an
 * order increase's main MR line (every supplier, at its rate). The quote's unit, rate, discount and GST and the RFQ's
 * terms, locked; the quote's charges for the part ordered; its source the quote with its number; quote → PO in the
 * document flow; numbered when sent, held, received as any PO. Refused for an expired quote, an inactive supplier, more
 * than the line needs or the quote still offers. Its right: purchaseOrder_create.
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { AccessService } from '../src/core/authz/access.service';
import { DocumentService } from '../src/core/documents/documents.service';
import { DbService } from '../src/db/db.service';
import { GrnService } from '../src/modules/inventory/grn.service';
import { MrService } from '../src/modules/inventory/mr.service';
import { PoService } from '../src/modules/inventory/po.service';
import { PurchaseReturnService } from '../src/modules/inventory/purchase-return.service';
import { QuotationReviewService } from '../src/modules/inventory/quotation-review.service';
import { RfqService } from '../src/modules/inventory/rfq.service';
import { SuppliersService } from '../src/modules/masters/suppliers.service';
import { buyingSetup, inDays, refusal, registerTestJob } from './fixtures/purchasing';
import { legacyId } from '../src/compat/compat-ids';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
/** A buyer who makes POs from earlier quotes (purchaseOrder_create) but holds no RFQ right */
let pooja: string;

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => {
  s = await buyingSetup(app, owner, http);
  const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'pooja role', $2) returning id`,
    [s.t.tenantId, ['purchaseOrder_create', 'purchaseOrder_read', 'purchaseOrder_update', 'purchaseOrder_send']])).rows;
  const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, 'pooja', 'pooja', $2) returning id`, [s.t.tenantId, await bcrypt.hash('pw', 4)])).rows;
  await app.get(DbService).inContext({ tenantId: s.t.tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId: s.t.ahd }));
  pooja = (await http().post('/admin/auth/login').send({ userName: 'pooja', password: 'pw' })).body.accessToken;
});

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const as = (name: string) => bearer(s.t.users[name].token);
const reviews = () => app.get(QuotationReviewService);
const pos = () => app.get(PoService);
const mrs = () => app.get(MrService);
const earlier = (mrLineId: string, auth = bearer(pooja)) => http().get(`/admin/rfqs/earlier-quotes/${mrLineId}`).set(auth);
const fromQuote = (body: object, auth = bearer(pooja)) => http().post('/admin/purchase-orders/from-earlier-quote').set(auth).send(body);
const mrFigures = async (mrId: string) => (await s.inT((ctx) => mrs().figures(ctx, mrId))).map((f) => [f.figures.inRfq, f.figures.onOrder, f.figures.toRfq]);
/** The text drawn on a PDF's pages (pdf-lib: hex strings in deflated content streams), as mailer.test.ts reads it */
const pdfText = (pdf: Buffer): string => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const zlib = require('node:zlib') as typeof import('node:zlib');
  const out: string[] = [];
  const raw = pdf.toString('latin1');
  const re = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  for (let m = re.exec(raw); m; m = re.exec(raw)) {
    let body: string;
    try { body = zlib.inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1'); } catch { body = m[1]; }
    for (const t of body.matchAll(/<([0-9A-Fa-f]+)> Tj/g)) out.push(Buffer.from(t[1], 'hex').toString('latin1'));
  }
  return out.join('\n');
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const binary = (r: any, cb: (err: Error | null, body: Buffer) => void) => { const chunks: Buffer[] = []; r.on('data', (c: Buffer) => chunks.push(c)); r.on('end', () => cb(null, Buffer.concat(chunks))); };
const quoteOf = async (rfqId: string, supplierId: string) => (await s.inT((ctx) => app.get(RfqService).get(ctx, rfqId))).quotes.find((q) => q.supplierId === supplierId && q.status === 'current') as { id: string; docId: string; number: string };

/**
 * Both suppliers quote the RFQ (Shree Paper Mart the paper only; Gujarat Board House paper, ink and 500 freight); the
 * reviewer gives the paper to `paperTo`, the ink to Gujarat Board House when `ink`; a draft PO each
 */
const reviewed = async ({ paperIn = 'Sheets', paperTo = 'mumbai', ink = false, localQty }: { paperIn?: 'Sheets' | 'Ream'; paperTo?: 'mumbai' | 'local'; ink?: boolean; localQty?: number } = {}) => {
  const { mr, rfq } = await s.sentRfq({ paperIn });
  const [paper, inkLine] = rfq.lines;
  const [mumbaiRate, localRate] = paperIn === 'Ream' ? [4500, 4600] : [9, 9.2];
  await s.quote(rfq.id, { supplierId: s.t.mumbai, validUntil: inDays(10), lines: [{ rfqLineId: paper.id, rate: mumbaiRate, gstPercent: 12 }] });
  await s.quote(rfq.id, { supplierId: s.t.local, validUntil: inDays(10), freightCharges: 500, lines: [{ rfqLineId: paper.id, rate: localRate, gstPercent: 12, ...(localQty ? { quantity: localQty } : {}) }, { rfqLineId: inkLine.id, rate: 800, gstPercent: 18 }] });
  const review = await s.inT(async (ctx) => reviews().sendRfqForReview(ctx, rfq.id, await s.who('nita')), 'nita');
  const by = async () => s.who('kavya');
  await s.inT(async (ctx) => reviews().award(ctx, await by(), review.id, paper.id, [{ supplierId: paperTo === 'mumbai' ? s.t.mumbai : s.t.local }]), 'kavya');
  if (ink) await s.inT(async (ctx) => reviews().award(ctx, await by(), review.id, inkLine.id, [{ supplierId: s.t.local }]), 'kavya');
  const { poIds } = await s.inT(async (ctx) => reviews().sendForPo(ctx, await by(), review.id), 'kavya');
  return { mr, rfq, poIds, reviewId: review.id };
};
/**
 * A PO from the review cancelled, its quantity released on the review (S5c, the current app's Release to new RFQ:
 * until then the review holds it): the MR needs it again
 */
const cancelReleased = async (reviewId: string, poId: string, reason: string) => {
  await s.inT((ctx) => pos().cancel(ctx, poId, reason));
  await s.inT(async (ctx) => reviews().dropAward(ctx, await s.who('kavya'), reviewId, { purchaseOrderId: poId, reason: 'buy it again' }), 'kavya');
};
/** The paper's PO (Shree Paper Mart) cancelled: MR line 1 needs its 3000 sheets again */
const cancelledPaperPo = async (paperIn: 'Sheets' | 'Ream' = 'Sheets', localQty?: number) => {
  const made = await reviewed({ paperIn, localQty });
  await cancelReleased(made.reviewId, made.poIds[0], 'supplier cannot deliver in time');
  return made;
};

describe('the MR line\'s own earlier quotes (its PO cancelled)', () => {
  test('offered with what the line needs and each still offers; a draft PO from one: the quote\'s rate, unit, GST and charges for the part ordered, the RFQ\'s terms, locked; its source the quote', async () => {
    const { mr, rfq } = await cancelledPaperPo();
    const line = mr.lines[0];
    expect(await mrFigures(mr.id)).toEqual([[0, 0, 3000], [0, 0, 5]]);
    // The buyer who makes POs sees them without an RFQ right (the current app's rights); an MR reader does not
    const offered = await earlier(line.id);
    expect(offered.status).toBe(200);
    expect(offered.body.data.map((o: Record<string, unknown>) => [o.supplierName, o.basis, o.rate, o.uom, o.need, o.free, o.enough, o.supplierActive, o.cancelledPo])).toEqual([
      ['Shree Paper Mart', 'this_line', 9, 'Sheets', 3000, 3000, true, true, 'Draft PO'], ['Gujarat Board House', 'this_line', 9.2, 'Sheets', 3000, 3000, true, true, null],
    ]);
    expect((await earlier(line.id, as('ravi'))).status).toBe(403);

    const local = await quoteOf(rfq.id, s.t.local);
    const refusedBuyer = await fromQuote({ mrLineId: line.id, quoteId: local.id }, as('nita'));
    expect([refusedBuyer.status, refusedBuyer.body.message]).toEqual([403, 'You do not have the right to do this (purchaseOrder_create)']);
    expect((await fromQuote({ quoteId: local.id })).body.message).toBe('Choose the MR line');
    const made = await fromQuote({ mrLineId: line.id, quoteId: local.id });
    expect([made.status, made.body.message]).toEqual([201, 'Draft PO created from the earlier quote. It gets its PO number when it is sent.']);
    const po = made.body.data;
    // 3000 sheets at 9.20, CGST + SGST (Gujarat); of the quote's 500 freight its share of the quoted value
    // (27,600 of 31,600 = 436.71), as the current app; delivery a week out (the quote gave no days)
    expect(po).toMatchObject({
      number: null, label: 'Draft PO', status: 'draft', supplierId: s.t.local, source: 'old_quote', rfqId: rfq.id, sourceQuoteId: local.id, sourceRef: local.number, sourceReason: null,
      reviewId: null, paymentTerms: 'net_30', termsLocked: true, isInterState: false, deliveryDate: inDays(7), modeOfTransport: null,
      taxableAmount: 27600, cgstAmount: 1656, sgstAmount: 1656, freightCharges: 436.71, totalAmount: 31348.71,
      remarks: `Bought again for ${mr.number}: rates from ${local.number} on ${rfq.number}, without a new RFQ`,
    });
    expect(po.lines.map((l: Record<string, unknown>) => [l.mrLineId, l.rfqLineId, l.quantity, l.uom, l.quantityStock, l.rate, l.rateLocked, l.gstPercent])).toEqual([[line.id, rfq.lines[0].id, 3000, 'Sheets', 3000, 9.2, true, 12]]);
    expect(await mrFigures(mr.id)).toEqual([[0, 3000, 0], [0, 0, 5]]);
    // The document flow: the quote → the PO, and the MR → the PO
    const docs = app.get(DocumentService);
    expect((await s.inT((ctx) => docs.flow(ctx, local.docId))).filter((f) => f.id === po.id).map((f) => [f.relation, f.depth])).toEqual([['ordered_as', 1]]);
    expect((await s.inT((ctx) => docs.flow(ctx, mr.id))).filter((f) => f.id === po.id).map((f) => f.depth)).toContain(1);
    // Its PDF names the RFQ and the supplier's quotation it was bought on (as the current app's)
    const pdf = await http().get(`/admin/purchase-orders/${po.id}/pdf`).set(bearer(pooja)).buffer(true).parse(binary);
    const text = pdfText(pdf.body as Buffer);
    for (const piece of ['Your quotation', local.number, rfq.number, mr.number]) expect(text).toContain(piece);
    // The MR can't be cancelled while the PO is open (as for one bought through an RFQ)
    expect(await refusal(s.inT((ctx) => mrs().cancel(ctx, mr.id, 'job dropped by the client')))).toMatch(/^Can't cancel MR-\d{4}-\d{4}: .*Draft PO \(draft\)/);
    // Bought once: a second PO is refused, the need is on order
    const again = await fromQuote({ mrLineId: line.id, quoteId: local.id });
    expect([again.status, again.body.message]).toEqual([409, `Nothing is left to buy for ${mr.number} line 1: it is in stock, in an RFQ or already ordered`]);
  });

  test('then a PO as any other: what the quote fixed stays locked, lowered gives the rest back, numbered when sent, held and resumed, received', async () => {
    const { mr, rfq } = await cancelledPaperPo();
    const local = await quoteOf(rfq.id, s.t.local);
    const po = (await fromQuote({ mrLineId: mr.lines[0].id, quoteId: local.id })).body.data;
    const update = (input: Parameters<PoService['update']>[2]) => s.inT((ctx) => pos().update(ctx, po.id, input), 'nita');
    expect(await refusal(update({ paymentTerms: 'net_60' } as never))).toBe('The payment terms of Draft PO come from its RFQ (locked): they can\'t be changed on the PO');
    expect(await refusal(update({ lines: [{ lineId: po.lines[0].id, quantity: 2500, rate: 8 }] } as never))).toBe('Line 1: the rate comes from the quote (locked): it can\'t be changed on the PO');
    expect(await refusal(update({ lines: [{ lineId: po.lines[0].id, quantity: 3100 }] }))).toBe("Line 1: can't order more than 3000 Sheets (what it was made with)");
    await update({ lines: [{ lineId: po.lines[0].id, quantity: 2500 }] });
    expect(await mrFigures(mr.id)).toEqual([[0, 2500, 500], [0, 0, 5]]);
    const send = await http().post(`/admin/purchase-orders/${po.id}/send`).set(bearer(pooja)).send({ via: 'manual' });
    expect(send.body.message).toBe('Draft PO needs a mode of transport before it is sent');
    await update({ modeOfTransport: 'road' });
    expect((await http().post(`/admin/purchase-orders/${po.id}/hold`).set(bearer(pooja)).send({ reason: 'client payment pending' })).body.data).toMatchObject({ status: 'draft', onHold: true });
    expect((await http().post(`/admin/purchase-orders/${po.id}/send`).set(bearer(pooja)).send({ via: 'manual' })).body.message).toBe('Draft PO is on hold: resume it first');
    await http().post(`/admin/purchase-orders/${po.id}/resume`).set(bearer(pooja)).send({});
    const sent = (await http().post(`/admin/purchase-orders/${po.id}/send`).set(bearer(pooja)).send({ via: 'manual' })).body.data;
    // The cancelled draft never took a number: this is the year's first
    expect(sent).toMatchObject({ number: expect.stringMatching(/^PO-\d{4}-0001$/), status: 'sent', source: 'old_quote', sourceRef: local.number, supplierSnapshot: { name: 'Gujarat Board House' } });

    const grns = app.get(GrnService);
    const grn = await s.inT(async (ctx) => grns.create(ctx, { poId: po.id, storageLocationId: s.t.store, lines: [{ poLineId: po.lines[0].id, quantity: 2500 }] }, await s.who('sunil')), 'sunil');
    await s.inT(async (ctx) => grns.sendToQc(ctx, grn.id, await s.who('sunil')), 'sunil');
    await s.inT(async (ctx) => grns.recordQc(ctx, await s.who('qadir'), grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: 2500 }] }), 'qadir');
    expect(await s.inT((ctx) => pos().get(ctx, po.id))).toMatchObject({ status: 'received', lines: [{ receivedStock: 2500, status: 'received' }] });
    // Received: in the job's stock (reserved for it), no longer on order; the 500 left is still to buy
    expect(await mrFigures(mr.id)).toEqual([[0, 0, 500], [0, 0, 5]]);
  });

  test('refused: an expired quote, an inactive supplier, a quote not of this line, more than the line needs or the quote still offers (in the quote\'s unit)', async () => {
    // The RFQ asks the paper by the Ream (6 Ream = 3000 sheets); Gujarat Board House quoted only 4 Ream of it
    const { mr, rfq } = await cancelledPaperPo('Ream', 4);
    const [paper, ink] = mr.lines;
    const local = await quoteOf(rfq.id, s.t.local);
    const shree = await quoteOf(rfq.id, s.t.mumbai);
    expect((await earlier(paper.id)).body.data.map((o: Record<string, unknown>) => [o.supplierName, o.uom, o.need, o.free, o.enough])).toEqual([
      ['Shree Paper Mart', 'Ream', 6, 6, true], ['Gujarat Board House', 'Ream', 6, 4, false],
    ]);
    const refused = async (body: object) => { const r = await fromQuote(body); return [r.status, r.body.message]; };
    expect(await refused({ mrLineId: paper.id, quoteId: local.id }))
      .toEqual([409, `${local.number} offers only 4 Ream more for this (what Gujarat Board House was already ordered on it is taken): order that much or less, or ask with a new RFQ`]);
    expect(await refused({ mrLineId: paper.id, quoteId: shree.id, quantity: 7 })).toEqual([422, `${mr.number} line 1 still needs only 6 Ream (3000 Sheets); asked 7 Ream`]);
    expect(await refused({ mrLineId: paper.id, quoteId: shree.id, quantity: -1 })).toEqual([422, 'The quantity is a number of Ream more than 0']);
    expect(await refused({ mrLineId: ink.id, quoteId: shree.id })).toEqual([422, `That quote is not one of the earlier quotes for ${mr.number} line 2 (a supplier's current quote on an RFQ that asked for it)`]);
    // Part from the quote that offers 4 Ream: 4 Ream = 2000 sheets at 4600; the line needs 2 Ream more
    const part = await fromQuote({ mrLineId: paper.id, quoteId: local.id, quantity: 4 });
    expect(part.body.data.lines.map((l: Record<string, unknown>) => [l.quantity, l.uom, l.quantityStock, l.rate])).toEqual([[4, 'Ream', 2000, 4600]]);
    expect((await mrFigures(mr.id))[0]).toEqual([0, 2000, 1000]);

    // Expired: no longer offered, and refused
    await owner.query(`update quotes set valid_until = $1 where supplier_id = $2`, [inDays(-1), s.t.mumbai]);
    expect((await earlier(paper.id)).body.data.map((o: { supplierName: string }) => o.supplierName)).toEqual(['Gujarat Board House']);
    expect(await refused({ mrLineId: paper.id, quoteId: shree.id })).toEqual([422, `${shree.number} expired on ${inDays(-1)}: ask for fresh prices with a new RFQ`]);
    // Valid again but the supplier made inactive: shown as such, refused
    await owner.query(`update quotes set valid_until = $1 where supplier_id = $2`, [inDays(3), s.t.mumbai]);
    await s.inT((ctx) => app.get(SuppliersService).setStatus(ctx, s.t.mumbai, 0, 'stopped trading'));
    expect((await earlier(paper.id)).body.data.find((o: { supplierName: string }) => o.supplierName === 'Shree Paper Mart')).toMatchObject({ supplierActive: false, need: 2, free: 6 });
    expect(await refused({ mrLineId: paper.id, quoteId: shree.id })).toEqual([422, 'Shree Paper Mart is inactive: a PO can\'t be made for them']);
  });
});

describe('a re-order after a debit note and an order increase (the current app\'s old quotes)', () => {
  test('a re-order line: the original line\'s RFQ quotes from the other suppliers, never the debit-noted one\'s; the PO says it is a re-order after a debit note', async () => {
    const { mr, rfq, poIds } = await reviewed({ paperTo: 'local', ink: true });
    const po = await s.inT((ctx) => pos().update(ctx, poIds[0], { deliveryDate: inDays(7), modeOfTransport: 'road' }), 'nita');
    await s.inT(async (ctx) => pos().send(ctx, po.id, 'manual', await s.who('nita')), 'nita');
    const grns = app.get(GrnService);
    const grn = await s.inT(async (ctx) => grns.create(ctx, { poId: po.id, storageLocationId: s.t.store, lines: po.lines.map((l) => ({ poLineId: l.id, quantity: l.quantity })) }, await s.who('sunil')), 'sunil');
    await s.inT(async (ctx) => grns.sendToQc(ctx, grn.id, await s.who('sunil')), 'sunil');
    const qc = await s.inT(async (ctx) => grns.recordQc(ctx, await s.who('qadir'), grn.id, { lines: [{ lineId: grn.lines[0].id, rejected: 300, reason: 'gsm_not_matching' }, { lineId: grn.lines[1].id, accepted: 5 }] }), 'qadir');
    const returns = app.get(PurchaseReturnService);
    await s.inT(async (ctx) => returns.send(ctx, await s.who('mohan'), qc.purchaseReturnId as string, { via: 'manual' }), 'mohan');
    const d = await s.inT(async (ctx) => returns.decide(ctx, await s.who('mohan'), qc.purchaseReturnId as string, { decision: 'debit_note' }), 'mohan');
    const reorder = await s.inT((ctx) => mrs().get(ctx, d.reorderMrs[0].id));
    const line = reorder.lines[0];
    // Reviewed and sent to buying like any MR
    const notYet = await fromQuote({ mrLineId: line.id, quoteId: (await quoteOf(rfq.id, s.t.mumbai)).id });
    expect([notYet.status, notYet.body.message]).toEqual([409, `${reorder.number} line 1 is not approved`]);
    await s.inT(async (ctx) => mrs().review(ctx, await s.who('meena'), reorder.id, [{ lineId: line.id, decision: 'approve' }]), 'meena');
    await s.inT(async (ctx) => mrs().sendForRfq(ctx, await s.who('meena'), reorder.id), 'meena');

    const offered = (await earlier(line.id)).body.data;
    expect(offered.map((o: Record<string, unknown>) => [o.supplierName, o.basis, o.rfqNumber, o.need, o.free, o.enough])).toEqual([['Shree Paper Mart', 'reorder', rfq.number, 300, 3000, true]]);
    const local = await quoteOf(rfq.id, s.t.local);
    const debited = await fromQuote({ mrLineId: line.id, quoteId: local.id });
    expect([debited.status, debited.body.message]).toEqual([422, `Gujarat Board House's goods for ${reorder.number} line 1 were settled by a debit note: its quote ${local.number} is not offered again`]);

    const shree = await quoteOf(rfq.id, s.t.mumbai);
    const made = (await fromQuote({ mrLineId: line.id, quoteId: shree.id })).body.data;
    // 300 sheets at 9.00, IGST (Maharashtra); no freight on that quote
    expect(made).toMatchObject({
      supplierId: s.t.mumbai, source: 'old_quote', rfqId: rfq.id, sourceRef: shree.number, sourceReason: 'debit_note', isInterState: true, taxableAmount: 2700, igstAmount: 324,
      freightCharges: 0, totalAmount: 3024, remarks: `Re-order after a debit note (${reorder.number}): rates from ${shree.number} on ${rfq.number}, without a new RFQ`,
    });
    expect(made.lines.map((l: Record<string, unknown>) => [l.mrLineId, l.quantity, l.uom, l.rate])).toEqual([[line.id, 300, 'Sheets', 9]]);
    expect(await mrFigures(reorder.id)).toEqual([[0, 300, 0]]);
    // The original MR is not touched: its line is covered by the re-order
    expect(await mrFigures(mr.id)).toEqual([[0, 0, 0], [0, 0, 0]]);
  });

  test('an order increase (a supplementary MR made from the main MR): the main line\'s quotes, every supplier, at its quoted rate for the extra', async () => {
    const { mr, po } = await s.sentPo('local');
    const extra = await s.inT((ctx) => mrs().create(ctx, { mrType: 'supplementary', plantId: s.t.ahd, jobDocId: mr.jobDocId, purpose: 'Order increase: 10000 → 11000', lines: [{ itemId: s.t.paper, quantity: 500 }] }), 'ravi');
    await s.inT((ctx) => mrs().submit(ctx, extra.id), 'ravi');
    await s.inT(async (ctx) => mrs().review(ctx, await s.who('meena'), extra.id, [{ lineId: extra.lines[0].id, decision: 'approve' }]), 'meena');
    await s.inT(async (ctx) => mrs().sendForRfq(ctx, await s.who('meena'), extra.id), 'meena');
    const line = extra.lines[0];
    // A supplementary MR for wastage (not made from a main MR) has no earlier quotes
    expect((await earlier(line.id)).body.data).toEqual([]);
    await s.inT((ctx) => app.get(DocumentService).link(ctx, { fromId: mr.id, toId: extra.id, relation: 'supplemented_by' }));

    // Gujarat Board House's quote is all ordered on the main PO: at its rate it is offered for the extra all the same
    const offered = (await earlier(line.id)).body.data;
    expect(offered.map((o: Record<string, unknown>) => [o.supplierName, o.basis, o.rate, o.need, o.free, o.enough])).toEqual([['Gujarat Board House', 'order_increase', 9.2, 500, 500, true]]);
    const made = (await fromQuote({ mrLineId: line.id, quoteId: offered[0].quoteId })).body.data;
    // 500 sheets at 9.20 less the quote's 5% = 4370, CGST + SGST 6% each; freight: 4,600 of the 31,600 quoted = 72.78
    expect(made).toMatchObject({
      supplierId: s.t.local, sourceReason: 'order_increase', rfqId: po.rfqId, discountPercent: 5, taxableAmount: 4370, cgstAmount: 262.2, sgstAmount: 262.2, freightCharges: 72.78, totalAmount: 4967.18,
      remarks: `Order increase (${extra.number}): rates from ${offered[0].quoteNumber} on ${offered[0].rfqNumber}, without a new RFQ`,
    });
    expect(await mrFigures(extra.id)).toEqual([[0, 500, 0]]);
  });

  test('S5c, the current screens: shortfall-sourcing and the earlier RFQ panel of an order increase (the main MR\'s RFQ, every supplier at its rate); a job MR has none', async () => {
    const { mr, po } = await s.sentPo('local');
    const extra = await s.inT((ctx) => mrs().create(ctx, { mrType: 'supplementary', plantId: s.t.ahd, jobDocId: mr.jobDocId, purpose: 'Order increase: 10000 → 11000', lines: [{ itemId: s.t.paper, quantity: 500 }] }), 'ravi');
    await s.inT((ctx) => mrs().submit(ctx, extra.id), 'ravi');
    await s.inT(async (ctx) => mrs().review(ctx, await s.who('meena'), extra.id, [{ lineId: extra.lines[0].id, decision: 'approve' }]), 'meena');
    await s.inT(async (ctx) => mrs().sendForRfq(ctx, await s.who('meena'), extra.id), 'meena');
    await s.inT((ctx) => app.get(DocumentService).link(ctx, { fromId: mr.id, toId: extra.id, relation: 'supplemented_by' }));
    const C = '/compat/admin/inventory/material-requisition';
    const get = (url: string) => http().get(`${C}${url}`).set(bearer(s.t.users.nita.token));
    expect((await get(`/${legacyId(mr.id)}/shortfall-sourcing`)).body.data).toEqual({ applies: false });
    expect((await get(`/${legacyId(mr.id)}/earlier-rfq`)).body.data).toBeNull();
    const sourcing = (await get(`/${legacyId(extra.id)}/shortfall-sourcing`)).body.data;
    expect(sourcing).toMatchObject({ applies: true, kind: 'order_increase', parentMr: { _id: legacyId(mr.id), requisitionNo: mr.number }, rfq: { _id: legacyId(po.rfqId as string) } });
    expect(sourcing.options.map((o: { supplier: { supplierName: string }; complete: boolean; enough: boolean; total: number }) => [o.supplier.supplierName, o.complete, o.enough, o.total])).toEqual([['Gujarat Board House', true, true, 4600]]);
    const context = (await get(`/${legacyId(extra.id)}/earlier-rfq`)).body.data;
    expect(context).toMatchObject({ applies: true, kind: 'order_increase', rfq: { rfqNumber: expect.stringMatching(/^RFQ-/), paymentTermsLabel: 'Net 30 days' } });
    expect(context.quotes.map((q: { _id: string; supplierName: string }) => [q._id, q.supplierName])).toEqual([[sourcing.options[0].quoteId, 'Gujarat Board House']]);
    expect(context.after.map((p: { poNumber: string; supplierName: string; lines: unknown[] }) => [p.poNumber, p.supplierName, p.lines.length])).toEqual([[po.number, 'Gujarat Board House', 2]]);
    expect(context.review).toMatchObject({ csNumber: expect.stringMatching(/^CS-/), selectedSuppliers: ['Gujarat Board House'] });
    // The dialog's PO from the earlier quote takes the option's quote id
    await owner.query(`update roles set permissions = permissions || '{purchaseOrder_create}' where name = 'nita role'`);
    const relog = (await http().post('/admin/auth/login').send({ userName: 'nita', password: 'pw' })).body.accessToken;
    const made = await http().post('/compat/admin/inventory/purchase-order/from-old-quote').set(bearer(relog)).send({ materialRequisition: legacyId(extra.id), quoteId: sourcing.options[0].quoteId });
    expect(made.status).toBe(201);
  });
});

describe('one PO for several MR lines from the same supplier\'s quote (owner decision 2026-10-31, as the current app\'s re-order PO)', () => {
  test('{ mrId, quoteId }: the MR\'s lines that still need buying, ONE draft PO with a line each, the quote\'s charges for all ordered; refused when the quote does not cover a line', async () => {
    // Both lines bought from Gujarat Board House on one PO, which is cancelled: the MR needs both again
    const { mr, rfq, poIds, reviewId } = await reviewed({ paperTo: 'local', ink: true });
    await cancelReleased(reviewId, poIds[0], 'supplier cannot deliver in time');
    expect(await mrFigures(mr.id)).toEqual([[0, 0, 3000], [0, 0, 5]]);
    const local = await quoteOf(rfq.id, s.t.local);
    const shree = await quoteOf(rfq.id, s.t.mumbai);
    // Shree Paper Mart quoted the paper only: it does not cover the ink line
    const notAll = await fromQuote({ mrId: mr.id, quoteId: shree.id });
    expect([notAll.status, notAll.body.message]).toEqual([422, `That quote does not cover ${mr.number} line 2 (Process Cyan): it is not one of its earlier quotes. Make the PO for the lines it covers (mrLineIds), or ask with a new RFQ`]);
    // A quantity is for one line only
    expect((await fromQuote({ mrId: mr.id, quoteId: local.id, quantity: 100 })).body.message).toBe('A quantity is given for one MR line (mrLineId) only: several lines are each bought for all they still need');

    const made = await fromQuote({ mrId: mr.id, quoteId: local.id });
    expect([made.status, made.body.message]).toEqual([201, 'Draft PO created from the earlier quote (2 lines). It gets its PO number when it is sent.']);
    const po = made.body.data;
    // 3000 sheets at 9.20 + 5 Kg at 800 = 31,600: everything quoted is ordered, so all its 500 freight; a week out
    expect(po).toMatchObject({
      status: 'draft', supplierId: s.t.local, source: 'old_quote', rfqId: rfq.id, sourceQuoteId: local.id, sourceRef: local.number, sourceReason: null, termsLocked: true,
      deliveryDate: inDays(7), taxableAmount: 31600, freightCharges: 500, remarks: `Bought again for ${mr.number}: rates from ${local.number} on ${rfq.number}, without a new RFQ`,
    });
    expect(po.lines.map((l: Record<string, unknown>) => [l.lineNo, l.mrLineId, l.rfqLineId, l.quantity, l.uom, l.rate, l.rateLocked])).toEqual([
      [1, mr.lines[0].id, rfq.lines[0].id, 3000, 'Sheets', 9.2, true], [2, mr.lines[1].id, rfq.lines[1].id, 5, 'Kg', 800, true],
    ]);
    expect(await mrFigures(mr.id)).toEqual([[0, 3000, 0], [0, 5, 0]]);
    expect((await s.inT((ctx) => app.get(DocumentService).flow(ctx, local.docId))).filter((f) => f.id === po.id).map((f) => f.relation)).toEqual(['ordered_as']);
    // Bought: nothing left for the MR
    const again = await fromQuote({ mrId: mr.id, quoteId: local.id });
    expect([again.status, again.body.message]).toEqual([409, `Nothing is left to buy for ${mr.number}: it is in stock, in an RFQ or already ordered (or not sent for RFQ by the approver)`]);
  });

  test('{ mrLineIds, quoteId }: the lines given, of one MR or several (one plant), each for all it needs; the quote\'s free quantity shared by the lines on one quoted line; the single-line call unchanged', async () => {
    const { mr, rfq, poIds, reviewId } = await reviewed({ paperTo: 'local', ink: true });
    await cancelReleased(reviewId, poIds[0], 'supplier cannot deliver in time');
    const shree = await quoteOf(rfq.id, s.t.mumbai);
    const refused = async (body: object) => { const r = await fromQuote(body); return [r.status, r.body.message]; };
    expect(await refused({ mrLineId: mr.lines[0].id, mrId: mr.id, quoteId: shree.id })).toEqual([422, 'Give one MR line (mrLineId), the MR lines (mrLineIds) or the MR (mrId): only one of them']);
    expect(await refused({ mrLineIds: [], quoteId: shree.id })).toEqual([422, 'mrLineIds: give the MR lines to buy (a list of their ids)']);
    expect(await refused({ mrLineIds: [mr.lines[0].id, mr.lines[0].id], quoteId: shree.id })).toEqual([422, 'An MR line is given twice']);
    expect(await refused({ mrLineIds: [mr.lines[0].id, 'x'], quoteId: shree.id })).toEqual([422, 'Not a valid MR line id: x']);
    // Lines of another plant can't share the PO
    const vapi = await s.inT((ctx) => mrs().create(ctx, { mrType: 'advance', plantId: s.t.vapi, purposeCategory: 'bulk_discount', lines: [{ itemId: s.t.paper, quantity: 10 }] }));
    expect(await refused({ mrLineIds: [mr.lines[0].id, vapi.lines[0].id], quoteId: shree.id })).toEqual([422, 'One PO is for one plant: these MR lines are of different plants']);
    // Just the paper from Shree's quote
    const one = await fromQuote({ mrLineIds: [mr.lines[0].id], quoteId: shree.id });
    expect([one.status, one.body.message]).toEqual([201, 'Draft PO created from the earlier quote. It gets its PO number when it is sent.']);
    expect(one.body.data.lines.map((l: Record<string, unknown>) => [l.mrLineId, l.quantity, l.rate])).toEqual([[mr.lines[0].id, 3000, 9]]);
    expect(await mrFigures(mr.id)).toEqual([[0, 3000, 0], [0, 0, 5]]);
  });

  test('lines of two MRs asked on one RFQ: one PO for both from the supplier that quoted them, each MR\'s flow showing it', async () => {
    // Two MRs' paper lines on one RFQ, both quoted by Gujarat Board House; its PO cancelled
    const a = await s.approvedMr();
    const b = await s.approvedMr();
    const rfqs = app.get(RfqService);
    const made = await s.inT(async (ctx) => rfqs.create(ctx, { plantId: s.t.ahd, lines: [{ mrLineId: a.lines[0].id }, { mrLineId: b.lines[0].id }], suppliers: [s.t.local], paymentTerms: 'net_30', quoteDeadline: inDays(5) }, await s.who('nita')), 'nita');
    await s.inT(async (ctx) => rfqs.send(ctx, made.id, await s.who('nita')), 'nita');
    const rfq = await s.inT((ctx) => rfqs.get(ctx, made.id));
    await s.quote(rfq.id, { supplierId: s.t.local, validUntil: inDays(10), lines: rfq.lines.map((l) => ({ rfqLineId: l.id, rate: 9.1, gstPercent: 12, deliveryDays: 4 })) });
    const review = await s.inT(async (ctx) => reviews().sendRfqForReview(ctx, rfq.id, await s.who('nita')), 'nita');
    for (const l of rfq.lines) await s.inT(async (ctx) => reviews().award(ctx, await s.who('kavya'), review.id, l.id, [{ supplierId: s.t.local }]), 'kavya');
    const { poIds } = await s.inT(async (ctx) => reviews().sendForPo(ctx, await s.who('kavya'), review.id), 'kavya');
    await cancelReleased(review.id, poIds[0], 'price dispute');
    const local = await quoteOf(rfq.id, s.t.local);

    const po = (await fromQuote({ mrLineIds: [b.lines[0].id, a.lines[0].id], quoteId: local.id })).body.data;
    // In the MRs' order; delivery by the quote's days (4)
    expect(po.lines.map((l: Record<string, unknown>) => [l.mrLineId, l.quantity, l.rate])).toEqual([[a.lines[0].id, 3000, 9.1], [b.lines[0].id, 3000, 9.1]]);
    expect(po).toMatchObject({ deliveryDate: inDays(4), remarks: `Bought again for ${a.number}, ${b.number}: rates from ${local.number} on ${rfq.number}, without a new RFQ` });
    for (const m of [a, b]) {
      expect((await s.inT((ctx) => app.get(DocumentService).flow(ctx, m.id))).filter((f) => f.id === po.id).map((f) => f.depth)).toContain(1);
      expect((await mrFigures(m.id))[0]).toEqual([0, 3000, 0]);
    }
  });
});
