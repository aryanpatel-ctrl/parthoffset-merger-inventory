/**
 * The buying side of the ERPNext comparison (report 2026-12-01 items 18, 19, 20): an MR's progress stored on the server
 * (per ordered / received / issued, its list words), kept in the transactions that move it and checked by the daily
 * reconcile; over-receipt per item and the right to go beyond it with a reason; one GRN and one gate entry for several
 * POs of one supplier and plant (each PO receives its own lines, one purchase return per PO); a delivery date per PO
 * line (the PO's is the earliest; overdue reads the lines); a direct PO from several MRs.
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import bcrypt from 'bcryptjs';
import { AccessService } from '../src/core/authz/access.service';
import { can } from '../src/core/authz/authz';
import { DocumentService } from '../src/core/documents/documents.service';
import { ProgressQueue } from '../src/core/progress/progress-queue.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { DbService } from '../src/db/db.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { PoService } from '../src/modules/purchasing/po.service';
import { GateEntryService } from '../src/modules/receiving/gate-entry.service';
import { GrnInput, GrnService, OVER_RECEIPT_PERCENT, QcInput } from '../src/modules/receiving/grn.service';
import { MrService } from '../src/modules/stock/mr.service';
import { buyingSetup, inDays, refusal, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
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

const as = (name: string) => ({ Authorization: `Bearer ${s.t.users[name].token}` });
const grns = () => app.get(GrnService);
/** As the GRN route: the caller's right to go beyond the over-receipt allowance comes with it */
const create = (input: GrnInput, by = 'sunil') => s.inT(async (ctx) => {
  const who = await s.who(by);
  return grns().create(ctx, input, who, { mayOverReceive: (org) => can(who, 'overDeliveryReceipt_allow', org) });
}, by);
const sendToQc = (id: string, by = 'sunil') => s.inT(async (ctx) => grns().sendToQc(ctx, id, await s.who(by)), by);
const qc = (id: string, input: QcInput, by = 'qadir') => s.inT(async (ctx) => grns().recordQc(ctx, await s.who(by), id, input), by);
const poOf = (id: string) => s.inT((ctx) => app.get(PoService).get(ctx, id));
const mrOf = (id: string) => s.inT((ctx) => app.get(MrService).get(ctx, id));
const progress = (m: Awaited<ReturnType<typeof mrOf>>) => ({ perOrdered: m.perOrdered, perReceived: m.perReceived, perIssued: m.perIssued, statusWord: m.statusWord });
const makePo = (body: object) => http().post('/admin/purchase-orders').set({ Authorization: `Bearer ${pooja}` }).send(body);
const send = (poId: string) => s.inT(async (ctx) => app.get(PoService).send(ctx, poId, 'manual', await s.who('nita')), 'nita');

describe('an MR\'s progress, stored on the server (report 2026-12-01 item 19)', () => {
  test('per ordered / received follow its PO and GRN in their own transactions; its list words; the daily check corrects a drift', async () => {
    const mr = await s.approvedMr();
    expect(progress(await mrOf(mr.id))).toEqual({ perOrdered: 0, perReceived: 0, perIssued: 0, statusWord: 'Pending' });
    // A direct PO for all its paper (3000 Sheets) and none of its ink: half its lines covered
    const res = await makePo({ supplierId: s.t.local, mrId: mr.id, deliveryDate: inDays(5), lines: [{ itemId: s.t.paper, mrLineId: mr.lines[0].id, quantity: 3000, rate: 9 }] });
    expect(res.status).toBe(201);
    const ordered = await mrOf(mr.id);
    // 3000 of 3005 asked (paper Sheets + ink Kg, as quantities): 99.834% (ERPNext's 3 decimals), Partially Ordered
    expect(progress(ordered)).toMatchObject({ perOrdered: 99.834, perReceived: 0, statusWord: 'Partially Ordered' });
    const po = await send(res.body.data.id);
    const grn = await create({ poId: po.id, storageLocationId: s.t.store, lines: [{ poLineId: po.lines[0].id, quantity: 1000 }] });
    await sendToQc(grn.id);
    expect((await mrOf(mr.id)).perReceived).toBe(0);
    await qc(grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: 1000 }] });
    // ERPNext's rules in order: Partially Received, then Partially Ordered (the last that holds) wins
    expect(progress(await mrOf(mr.id))).toMatchObject({ perOrdered: 99.834, perReceived: 33.278, statusWord: 'Partially Ordered' });
    // The MR list shows the word and filters on it
    const list = await http().get('/admin/material-requisitions?statusWord=Partially%20Ordered').set(as('ravi'));
    expect(list.status).toBe(200);
    expect(list.body.data.data.map((r: { id: string; perOrdered: number; statusWord: string }) => [r.id, r.perOrdered, r.statusWord])).toEqual([[mr.id, 99.834, 'Partially Ordered']]);
    expect((await http().get('/admin/material-requisitions?statusWord=received').set(as('ravi'))).body.data.data).toEqual([]);
    expect((await http().get('/admin/material-requisitions?statusWord=halfway').set(as('ravi'))).status).toBe(422);
    // Changed outside the app: the daily check finds and corrects it
    await owner.query('update material_requisitions set per_received = 5 where id = $1', [mr.id]);
    const drift = await s.inT((ctx) => app.get(ProgressQueue).reconcile(ctx));
    expect(drift).toEqual([expect.objectContaining({ kind: 'mr', id: mr.id, field: 'perReceived', stored: 5, worked: 33.278 })]);
    expect((await mrOf(mr.id)).perReceived).toBe(33.278);
    // Its PO keeps its own per_received (ERPNext's), by a trigger on its lines
    expect((await poOf(po.id)).perReceived).toBe(33.333);
  });

  test('an approved MR with an item held reads as ERPNext\'s Pending (nothing ordered yet); the browser no longer works a word out', async () => {
    const jobId = await s.inT(async (ctx) => { const id = crypto.randomUUID(); await app.get(DocumentService).register(ctx, { id, docType: 'TJOB', companyId: s.t.companyId, plantId: s.t.ahd }); return id; });
    const mrs = app.get(MrService);
    const mr = await s.inT((ctx) => mrs.create(ctx, { mrType: 'job', plantId: s.t.ahd, jobDocId: jobId, lines: [{ itemId: s.t.paper, quantity: 100 }, { itemId: s.t.ink, quantity: 2 }] }), 'ravi');
    await s.inT((ctx) => mrs.submit(ctx, mr.id), 'ravi');
    await s.inT(async (ctx) => mrs.review(ctx, await s.who('meena'), mr.id, [{ lineId: mr.lines[0].id, decision: 'approve' }, { lineId: mr.lines[1].id, decision: 'hold', reason: 'rate check' }]), 'meena');
    const m = await mrOf(mr.id);
    expect([m.status, m.statusWord, m.perOrdered]).toEqual(['approved', 'Pending', 0]);
    expect(await s.inT((ctx) => app.get(ProgressQueue).reconcile(ctx, { fix: false }))).toEqual([]);
  });
});

describe('over-receipt per item and the right to go beyond it (report 2026-12-01 item 20)', () => {
  test('the plant allows none: refused; the item\'s own % lets it; beyond with overDeliveryReceipt_allow and a reason, recorded, the PO line receiving it', async () => {
    const { po } = await s.sentPo('local');
    const paper = po.lines.find((l) => l.itemId === s.t.paper) as (typeof po.lines)[number];
    await s.inT((ctx) => app.get(SettingsService).set(ctx, OVER_RECEIPT_PERCENT, 0));
    const lines = (quantity: number) => [{ poLineId: paper.id, quantity }];
    // No allowance, no right: refused (409), the message naming the right
    expect(await refusal(create({ poId: po.id, storageLocationId: s.t.store, lines: lines(3100) }))).toBe(`Line 1: only 3000 Sheets are still open on ${po.number}`);
    expect(await refusal(create({ poId: po.id, storageLocationId: s.t.store, lines: lines(3100), overReceiptReason: 'heavy reels' })))
      .toBe(`Line 1: only 3000 Sheets are still open on ${po.number}. Receiving more needs the right overDeliveryReceipt_allow`);
    // The item's own 5%: 3150 may come
    await s.inT((ctx) => app.get(ItemsService).update(ctx, s.t.paper, { overDeliveryReceiptAllowance: 5 }));
    const within = await create({ poId: po.id, storageLocationId: s.t.store, lines: lines(3100) });
    expect(within.overReceiptReason).toBeNull();
    await s.inT((ctx) => grns().cancel(ctx, within.id, 'typed the wrong count'));
    await s.inT((ctx) => app.get(ItemsService).update(ctx, s.t.paper, { overDeliveryReceiptAllowance: null }));
    // The right: sunil gets overDeliveryReceipt_allow; a reason is still asked (422), then it goes and is recorded
    await owner.query(`update roles set permissions = permissions || '{overDeliveryReceipt_allow}' where name = 'sunil role'`);
    expect(await refusal(create({ poId: po.id, storageLocationId: s.t.store, lines: lines(3300) }))).toBe(`Line 1: only 3000 Sheets are still open on ${po.number}: say why more is received (the over-receipt reason)`);
    const http422 = await http().post('/admin/grns').set(as('sunil')).send({ poId: po.id, storageLocationId: s.t.store, lines: lines(3300) });
    expect(http422.status).toBe(422);
    const beyond = await create({ poId: po.id, storageLocationId: s.t.store, lines: lines(3300), overReceiptReason: 'supplier sent a full extra bundle' });
    expect(beyond).toMatchObject({ overReceiptReason: 'supplier sent a full extra bundle', overReceiptBy: s.t.users.sunil.id });
    const [log] = (await owner.query(`select reason from change_log where doc_id = $1 and changes::text like '%over-receipt%'`, [beyond.id])).rows;
    expect(log.reason).toBe('supplier sent a full extra bundle');
    await sendToQc(beyond.id);
    await qc(beyond.id, { lines: [{ lineId: beyond.lines[0].id, accepted: 3300 }] });
    expect((await poOf(po.id)).lines.find((l) => l.id === paper.id)).toMatchObject({ receivedStock: 3300, status: 'received' });
  });
});

describe('one GRN and one gate entry for several POs of a supplier (report 2026-12-01 item 18)', () => {
  test('each PO receives its own lines and rejects into its own return; another supplier\'s PO refused; the GRN names every PO; cancelled, each PO gives back', async () => {
    const a = (await s.sentPo('local')).po;
    const b = (await s.sentPo('local')).po;
    const other = (await s.sentPo('mumbai')).po;
    const paperOf = (p: typeof a) => p.lines.find((l) => l.itemId === s.t.paper) as (typeof a.lines)[number];
    expect(await refusal(create({ poId: a.id, storageLocationId: s.t.store, lines: [{ poLineId: paperOf(a).id, quantity: 10 }, { poLineId: other.lines[0].id, quantity: 1 }] })))
      .toBe(`${other.label} is Shree Paper Mart's, not Gujarat Board House's: one GRN takes the POs of one supplier`);
    // One lorry, two POs: the gate entry takes both, the GRN takes the entry
    const entry = await s.inT(async (ctx) => app.get(GateEntryService).create(ctx, {
      poId: a.id, poIds: [b.id], vehicleNo: 'GJ01AB1234', challanNo: 'CH-77', lines: [{ poLineId: paperOf(a).id, challanQuantity: 1000 }, { poLineId: paperOf(b).id, challanQuantity: 500 }],
    }, await s.who('sunil')), 'sunil');
    expect(entry).toMatchObject({ poIds: [a.id, b.id], poNumber: `${a.number}, ${b.number}`, unordered: false });
    expect(await refusal(create({ poId: a.id, storageLocationId: s.t.store, gateEntryId: entry.id, lines: [{ poLineId: paperOf(a).id, quantity: 1000 }] })))
      .toBe(`${entry.number} is for ${a.number}, ${b.number}: receive all its POs' goods on the GRN`);
    const grn = await create({ poId: a.id, storageLocationId: s.t.store, gateEntryId: entry.id, lines: [{ poLineId: paperOf(a).id, quantity: 1000 }, { poLineId: paperOf(b).id, quantity: 500 }] });
    expect(grn).toMatchObject({ poId: a.id, poIds: [a.id, b.id], poNumber: `${a.number}, ${b.number}`, challanNo: 'CH-77' });
    expect(grn.lines.map((l) => l.challanQuantity)).toEqual([1000, 500]);
    const flowB = await s.inT((ctx) => app.get(DocumentService).flow(ctx, b.id));
    expect(flowB.some((f) => f.id === grn.id)).toBe(true);
    await sendToQc(grn.id);
    const done = await qc(grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: 900, rejected: 100, reason: 'physical_damage' }, { lineId: grn.lines[1].id, accepted: 450, rejected: 50, reason: 'physical_damage' }] });
    expect((done as { purchaseReturnIds?: string[] }).purchaseReturnIds).toHaveLength(2);
    expect(paperOf(await poOf(a.id)).receivedStock).toBe(900);
    expect(paperOf(await poOf(b.id)).receivedStock).toBe(450);
    const returns = (await owner.query('select po_id from purchase_returns where grn_id = $1 order by po_id', [grn.id])).rows.map((r) => r.po_id);
    expect(returns.sort()).toEqual([a.id, b.id].sort());
    // The GRN list shows both POs; filtered by the second PO it is there too
    const list = await http().get(`/admin/grns?poId=${b.id}`).set(as('sunil'));
    expect(list.status).toBe(200);
    expect(list.body.data.data.map((r: { id: string; poNumber: string }) => [r.id, r.poNumber])).toEqual([[grn.id, `${a.number}, ${b.number}`]]);
    // Cancelled while its returns are untouched drafts: each PO gives back what it received
    await s.inT(async (ctx) => grns().cancel(ctx, grn.id, 'receipt typed against the wrong delivery', await s.who('sunil')), 'sunil');
    expect(paperOf(await poOf(a.id)).receivedStock).toBe(0);
    expect(paperOf(await poOf(b.id)).receivedStock).toBe(0);
  });

  test('the database refuses a GRN line of another supplier\'s PO, however it is written', async () => {
    const a = (await s.sentPo('local')).po;
    const other = (await s.sentPo('mumbai')).po;
    const grn = await create({ poId: a.id, storageLocationId: s.t.store, lines: [{ poLineId: a.lines[0].id, quantity: 10 }] });
    const err = await owner.query('update grn_lines set po_line_id = $1 where grn_id = $2', [other.lines[0].id, grn.id]).then(() => null, (e: Error) => e.message);
    expect(err).toMatch(/A receipt takes the POs of one supplier and plant/);
  });
});

describe('a delivery date per PO line (report 2026-12-01 item 18)', () => {
  test('a line\'s own date; the PO\'s is the earliest; overdue reads the lines still to come; a past date refused', async () => {
    const { po: draft } = await s.sentPo('local', { send: false });
    const [paper, ink] = draft.lines;
    const pos = app.get(PoService);
    expect(await refusal(s.inT((ctx) => pos.update(ctx, draft.id, { lines: [{ lineId: paper.id, deliveryDate: inDays(-1) }] }), 'nita')))
      .toBe(`Line ${paper.lineNo}: the delivery date can't be in the past (${inDays(-1)})`);
    const dated = await s.inT((ctx) => pos.update(ctx, draft.id, { lines: [{ lineId: paper.id, deliveryDate: inDays(3) }, { lineId: ink.id, deliveryDate: inDays(9) }] }), 'nita');
    expect(dated.deliveryDate).toBe(inDays(3));
    expect(dated.lines.map((l) => l.deliveryDate)).toEqual([inDays(3), inDays(9)]);
    const sent = await send(draft.id);
    // The paper's date passes; it is overdue by the paper; once the paper is in, the ink is not due yet
    await owner.query('update po_lines set delivery_date = $1 where id = $2', [inDays(-2), paper.id]);
    const remind = await s.inT(async (ctx) => pos.remindDelivery(ctx, await s.who('nita'), sent.id), 'nita');
    expect(remind).toMatchObject({ dueDate: inDays(-2), daysLate: 2 });
    const grn = await create({ poId: sent.id, storageLocationId: s.t.store, lines: [{ poLineId: paper.id, quantity: 3000 }] });
    await sendToQc(grn.id);
    await qc(grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: 3000 }] });
    expect(await refusal(s.inT(async (ctx) => pos.remindDelivery(ctx, await s.who('nita'), sent.id), 'nita'))).toMatch(/is not overdue/);
    // The old PO screen shows each line's date
    const page = await http().get(`/compat/admin/inventory/purchase-order/${sent.id}`).set(as('nita'));
    expect(page.status).toBe(200);
    expect(page.body.data.items.map((l: { deliveryDate: string }) => l.deliveryDate)).toEqual([inDays(-2), inDays(9)]);
  });
});

describe('a direct PO from several MRs (report 2026-12-01 item 18)', () => {
  test('each line names its MR line; each MR in its flow; the over-plan check per line; an item on two MRs needs its line named', async () => {
    const one = await s.approvedMr();
    const two = await s.approvedMr();
    const res = await makePo({
      supplierId: s.t.local, mrIds: [one.id, two.id], deliveryDate: inDays(5),
      lines: [{ itemId: s.t.paper, mrLineId: one.lines[0].id, quantity: 3000, rate: 9 }, { itemId: s.t.paper, mrLineId: two.lines[0].id, quantity: 1000, rate: 9, deliveryDate: inDays(8) }],
    });
    expect(res.status).toBe(201);
    const po = res.body.data;
    expect(po.lines.map((l: { mrLineId: string; deliveryDate: string }) => [l.mrLineId, l.deliveryDate])).toEqual([[one.lines[0].id, inDays(5)], [two.lines[0].id, inDays(8)]]);
    for (const mr of [one, two]) {
      const flow = await s.inT((ctx) => app.get(DocumentService).flow(ctx, mr.id));
      expect(flow.some((f) => f.id === po.id)).toBe(true);
    }
    // Its MR lines found by item when there is one; two MRs with the item: say which
    const ambiguous = await makePo({ supplierId: s.t.local, mrIds: [one.id, two.id], deliveryDate: inDays(5), lines: [{ itemId: s.t.ink, quantity: 1, rate: 800 }] });
    expect([ambiguous.status, ambiguous.body.message]).toEqual([422, `"Process Cyan" is on more than one line of ${one.number}, ${two.number}: say which MR line this line orders for`]);
    // More than the plan leaves on the second MR's paper (2000 Sheets left): refused, naming that MR
    const over = await makePo({ supplierId: s.t.local, mrIds: [one.id, two.id], deliveryDate: inDays(5), lines: [{ itemId: s.t.paper, mrLineId: two.lines[0].id, quantity: 2500, rate: 9 }] });
    expect(over.status).toBe(422);
    expect(over.body.message).toContain(two.number);
  });
});
