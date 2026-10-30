/**
 * Stock counts on the database (the current app's inventory audits, backend only): a draft with its scope, started
 * (the lots in scope, each in one open count at a time), counted and recounted with the book quantity at that moment,
 * submitted once every line is counted, completed by a reviewer, then one adjustment of its differences: counted −
 * book AT THE COUNT (later movements stay), through the same approval and posting as any; no lot corrected twice.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { AccessService } from '../src/core/authz/access.service';
import { DocumentService } from '../src/core/documents/documents.service';
import { OrgService } from '../src/core/org/org.service';
import { StockAdjustmentService } from '../src/modules/inventory/stock-adjustment.service';
import { CountEntry, CountInput, StockCountService } from '../src/modules/inventory/stock-count.service';
import { PostingInput, StockLedgerService } from '../src/modules/inventory/stock-ledger.service';
import { buyingSetup, refusal, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;

const ROLES: Record<string, string[]> = {
  // The counter, the reviewer, the store manager (adjustments) and the approver
  nirav: ['inventoryAudit_create', 'inventoryAudit_update', 'inventoryAudit_read', 'stock_read'],
  leela: ['inventoryAudit_approve', 'inventoryAudit_read'],
  asha: ['stockAdjustment_create', 'stockAdjustment_update', 'stockAdjustment_read', 'stockAdjustment_post'],
  vikram: ['stockAdjustment_approve', 'stockAdjustment_read'],
};

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => {
  s = await buyingSetup(app, owner, http);
  const hash = await bcrypt.hash('pw', 4);
  for (const [name, perms] of Object.entries(ROLES)) {
    const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [s.t.tenantId, `${name} role`, perms])).rows;
    const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [s.t.tenantId, name, hash])).rows;
    await s.inT((ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId: s.t.ahd }));
    s.t.users[name] = { id, token: (await http().post('/admin/auth/login').send({ userName: name, password: 'pw' })).body.accessToken };
  }
});

const counts = () => app.get(StockCountService);
const adjustments = () => app.get(StockAdjustmentService);
const ledger = () => app.get(StockLedgerService);
const create = (input: CountInput, by = 'nirav') => s.inT(async (ctx) => counts().create(ctx, { plantId: s.t.ahd, title: 'Stock count', ...input }, await s.who(by)), by);
const start = (id: string, by = 'nirav') => s.inT(async (ctx) => counts().start(ctx, id, await s.who(by)), by);
const count = (id: string, entries: CountEntry[], by = 'nirav') => s.inT(async (ctx) => counts().count(ctx, id, entries, await s.who(by)), by);
const recount = (id: string, entries: CountEntry[], by = 'nirav') => s.inT(async (ctx) => counts().count(ctx, id, entries, await s.who(by), { recount: true }), by);
const submit = (id: string, by = 'nirav') => s.inT(async (ctx) => counts().submit(ctx, id, await s.who(by)), by);
const complete = (id: string, remarks = 'counted by two people', by = 'leela') => s.inT(async (ctx) => counts().complete(ctx, id, remarks, await s.who(by)), by);
const generate = (id: string, by = 'leela') => s.inT(async (ctx) => counts().generateAdjustment(ctx, id, await s.who(by)), by);
const cancel = (id: string, reason: string, by = 'nirav') => s.inT(async (ctx) => counts().cancel(ctx, id, reason, await s.who(by)), by);
const get = (id: string) => s.inT((ctx) => counts().get(ctx, id));
/** The count's adjustment submitted by the store manager, approved by the approver, posted */
const approveAndPost = async (adjustmentId: string) => {
  await s.inT(async (ctx) => adjustments().submit(ctx, adjustmentId, await s.who('asha')), 'asha');
  await s.inT(async (ctx) => adjustments().decide(ctx, await s.who('vikram'), adjustmentId, 'approve'), 'vikram');
  return s.inT(async (ctx) => adjustments().post(ctx, adjustmentId, await s.who('asha')), 'asha');
};
const post = (input: PostingInput) => s.inT((ctx) => ledger().post(ctx, input));
const opening = (itemId: string, quantity: number, rate: number, batch: string, storageLocationId = s.t.store) => post({ lines: [{ movementType: 'opening', itemId, storageLocationId, batch, quantity, rate }] });
const lot = async (itemId: string, batch: string) => (await s.inT((ctx) => ledger().balances(ctx, { itemId }))).find((r) => r.batch === batch && r.storageLocationId === s.t.store)?.quantity ?? 0;
const PAPER = 'Art Card - 300 GSM - ITC';
/** A count of the main store, started, counted as given (paper, ink), submitted and completed */
const countedAndCompleted = async (counted: { paper: number; ink: number }) => {
  const c = await create({ locationIds: [s.t.store] });
  const { lines } = await start(c.id);
  await count(c.id, lines.map((l) => ({ lineId: l.id, quantity: l.itemName === PAPER ? counted.paper : counted.ink })));
  await submit(c.id);
  return complete(c.id);
};

describe('a count', () => {
  test('started with the lots in scope, counted and recounted, reviewed; its adjustment is counted − book at the count (later movements stay) and goes through approval and posting', async () => {
    await opening(s.t.paper, 1000, 4, 'OPEN-P1');
    await opening(s.t.ink, 10, 450, 'C-1');
    await opening(s.t.paper, 50, 4, 'Q-1', s.t.qc);
    const c = await create({ title: 'October cycle count', countType: 'cycle', locationIds: [s.t.store] });
    expect(c).toMatchObject({ number: expect.stringMatching(/^AUD-\d{4}-0001$/), status: 'draft', countType: 'cycle', lines: [] });
    const started = await start(c.id);
    // The quarantine lot is outside the scope
    expect(started.lines.map((l) => [l.itemName, l.batch, l.stockType, l.bookAtStart])).toEqual([[PAPER, 'OPEN-P1', 'unrestricted', 1000], ['Process Cyan', 'C-1', 'unrestricted', 10]]);
    const [paper, ink] = started.lines;
    await count(c.id, [{ lineId: paper.id, quantity: 990 }, { lineId: ink.id, quantity: 10 }]);
    // After the count 100 sheets are issued: a real movement, it stays
    await post({ lines: [{ movementType: 'issue', itemId: s.t.paper, storageLocationId: s.t.store, batch: 'OPEN-P1', quantity: 100 }] });
    await recount(c.id, [{ lineId: ink.id, quantity: 9, remarks: 'one tin found empty' }]);
    const counted = await get(c.id);
    expect(counted.lines.map((l) => [l.counted, l.bookAtCount, l.recounted, l.bookAtRecount, l.currentQty, l.movedSinceCount, l.outdated, l.difference])).toEqual([
      [990, 1000, null, null, 900, -100, true, -10],
      [10, 10, 9, 10, 10, 0, false, -1],
    ]);
    expect((await submit(c.id)).status).toBe('pending_review');
    expect((await complete(c.id)).status).toBe('completed');

    const { adjustment, outdatedLines, correctedElsewhere } = await generate(c.id);
    expect(adjustment).toMatchObject({
      number: expect.stringMatching(/^ADJ-\d{4}-0001$/), status: 'draft', adjustmentType: 'audit', reasonCode: 'audit', countNumber: c.number,
      lines: [
        { quantity: -10, systemQty: 900, remarks: `From ${c.number}: counted 990 Sheets against 1000 in the books at the count; -100 moved since the count, 900 now` },
        { quantity: -1, systemQty: 10, remarks: `From ${c.number}: counted 9 Kg against 10 in the books at the count` },
      ],
    });
    expect(outdatedLines).toMatchObject([{ itemName: PAPER, counted: 990, bookAtCount: 1000, currentQty: 900, movedSinceCount: -100, difference: -10 }]);
    expect(correctedElsewhere).toEqual([]);
    expect(await refusal(generate(c.id))).toBe(`The adjustment of ${c.number} was already made (${adjustment.number})`);
    // Its lines are the count's
    expect(await refusal(s.inT(async (ctx) => adjustments().update(ctx, adjustment.id, { lines: [{ itemId: s.t.paper, storageLocationId: s.t.store, batch: 'OPEN-P1', quantity: -5 }] }, await s.who('asha')), 'asha')))
      .toBe(`${adjustment.number} holds the differences of stock count ${c.number}: only its posting date and remarks can change`);
    await approveAndPost(adjustment.id);
    // 900 − 10: the issue after the count stays
    expect([await lot(s.t.paper, 'OPEN-P1'), await lot(s.t.ink, 'C-1')]).toEqual([890, 9]);
    const flow = await s.inT((ctx) => app.get(DocumentService).flow(ctx, c.id));
    expect(flow.map((f) => [f.docType, f.relation, f.depth])).toEqual([['ADJ', 'adjusted_by', 1], ['MATDOC', 'posted_as', 2]]);
  });

  test('one lot in one open count at a time; a scope with nothing in it; counts only while in progress, each naming a line; a recount needs a count; submitted once all are counted; the reviewer completes; cancelled only while a draft or counting', async () => {
    await opening(s.t.paper, 1000, 4, 'OPEN-P1');
    const vapiStore = await s.inT((ctx) => app.get(OrgService).createStorageLocation(ctx, { plantId: s.t.vapi, code: 'STORE', name: 'Vapi store' }));
    expect(await refusal(create({ title: ' ' }))).toBe('A stock count needs a title');
    expect(await refusal(create({ itemTypes: ['metal'] }))).toMatch(/^Unknown item type "metal"/);
    expect(await refusal(create({ locationIds: [vapiStore.id] }))).toBe('Vapi store is not at the count\'s plant');
    const inks = await create({ title: 'Inks', itemTypes: ['ink'] });
    expect(await refusal(start(inks.id))).toBe(`No stock in the scope of ${inks.number}: nothing to count`);

    const a = await create({ title: 'A' });
    const b = await create({ title: 'B', locationIds: [s.t.store] });
    expect(await refusal(count(b.id, [{ lineId: randomUUID(), quantity: 5 }]))).toBe(`Counts are entered while ${b.number} is in progress (it is draft)`);
    const [line] = (await start(a.id)).lines;
    expect(await refusal(start(b.id))).toBe(`The same stock is already being counted in ${a.number} (in progress; 1 lot): two open counts of one shelf would both correct it. Complete or cancel that count first, or narrow this one's locations or item types.`);
    expect(await refusal(start(a.id))).toBe(`Can't start ${a.number}: it is in progress`);
    expect(await refusal(count(a.id, [{ lineId: randomUUID(), quantity: 5 }]))).toBe(`A line counted is not on ${a.number}: nothing was counted`);
    expect(await refusal(count(a.id, [{ lineId: line.id, quantity: -1 }]))).toBe('Line 1: the quantity counted is 0 or more');
    expect(await refusal(recount(a.id, [{ lineId: line.id, quantity: 995 }]))).toBe('Line 1 is not counted yet: count it before recounting');
    expect(await refusal(submit(a.id))).toBe('1 line is not counted yet (line 1)');
    // 2 Ream counted = 1000 Sheets; a new count replaces an earlier recount
    await count(a.id, [{ lineId: line.id, quantity: 2, uom: 'Ream' }]);
    expect((await get(a.id)).lines[0]).toMatchObject({ counted: 1000, difference: 0 });
    await recount(a.id, [{ lineId: line.id, quantity: 995 }]);
    expect((await count(a.id, [{ lineId: line.id, quantity: 998 }])).lines[0]).toMatchObject({ counted: 998, recounted: null, difference: -2 });
    await submit(a.id);
    expect(await refusal(count(a.id, [{ lineId: line.id, quantity: 997 }]))).toBe(`Counts are entered while ${a.number} is in progress (it is pending review)`);
    expect(await refusal(cancel(a.id, 'counted the wrong shelf'))).toBe(`Can't cancel ${a.number}: it is pending review`);
    expect(await refusal(complete(a.id, 'fine', 'nirav'))).toBe(`You do not have the right to complete ${a.number} for this company / plant (inventoryAudit_approve)`);
    await complete(a.id);
    expect(await refusal(generate(a.id, 'nirav'))).toBe(`You do not have the right to make the adjustment of ${a.number} for this company / plant (inventoryAudit_approve)`);
    // With A completed, B may count the same lot; counted exactly, there is nothing to adjust
    const { lines } = await start(b.id);
    await count(b.id, [{ lineId: lines[0].id, quantity: 1000 }]);
    await submit(b.id);
    await complete(b.id);
    expect(await refusal(generate(b.id))).toBe(`No differences on ${b.number}: no adjustment needed`);
    expect(await refusal(cancel(inks.id, 'no'))).toBe(`The reason to cancel ${inks.number} needs at least 5 characters`);
    expect(await cancel(inks.id, 'no inks in stock')).toMatchObject({ status: 'cancelled' });
  });
});

describe('no double correction', () => {
  test('another count\'s adjustment not posted yet holds this one back; one posted after this count leaves the lot out', async () => {
    await opening(s.t.paper, 1000, 4, 'OPEN-P1');
    await opening(s.t.ink, 10, 450, 'C-1');
    const a = await countedAndCompleted({ paper: 990, ink: 9 });
    const b = await countedAndCompleted({ paper: 980, ink: 10 });
    const { adjustment: bAdj } = await generate(b.id);
    expect(await refusal(generate(a.id))).toBe(`Another count's adjustment of the same stock is not posted yet: ${PAPER} in Main store, batch OPEN-P1 (${bAdj.number} of ${b.number}). Post or cancel it first, so the stock is not corrected twice. Nothing was made.`);
    await approveAndPost(bAdj.id);
    const { adjustment: aAdj, correctedElsewhere } = await generate(a.id);
    expect(aAdj.lines.map((l) => [l.itemName, l.quantity])).toEqual([['Process Cyan', -1]]);
    expect(correctedElsewhere).toMatchObject([{ itemName: PAPER, correctedBy: [`${bAdj.number} of ${b.number}`] }]);
    expect([await lot(s.t.paper, 'OPEN-P1'), await lot(s.t.ink, 'C-1')]).toEqual([980, 10]);
  });

  test('posting checks again: a count\'s adjustment of a lot another count\'s adjustment corrected after this count is refused (two made at the same moment)', async () => {
    await opening(s.t.paper, 1000, 4, 'OPEN-P1');
    const a = await countedAndCompleted({ paper: 990, ink: 0 });
    const { adjustment: aAdj } = await generate(a.id);
    const b = await countedAndCompleted({ paper: 980, ink: 0 });
    // As if B's adjustment was made at the same moment as A's (neither saw the other): A's set aside while B's is made
    await owner.query(`update documents set status = 'cancelled' where id = $1`, [aAdj.id]);
    const { adjustment: bAdj } = await generate(b.id);
    await owner.query(`update documents set status = 'draft' where id = $1`, [aAdj.id]);
    await approveAndPost(bAdj.id);
    expect(await refusal(approveAndPost(aAdj.id))).toBe(`${aAdj.number} (from ${a.number}) would correct stock a second time: line 1 (${PAPER} in Main store) was corrected after this count by ${bAdj.number} of ${b.number}. Cancel this adjustment (count again if the shelf is still off). Nothing was posted.`);
    expect(await lot(s.t.paper, 'OPEN-P1')).toBe(980);
  });
});

describe('through the API', () => {
  test('create, start, count, submit, complete and make the adjustment, with the answers the screens read', async () => {
    await opening(s.t.paper, 1000, 4, 'OPEN-P1');
    const call = (path: string, by: string, body: object = {}) => http().post(`/admin/stock-counts${path}`).set('Authorization', `Bearer ${s.t.users[by].token}`).send(body);
    const made = await call('', 'nirav', { plantId: s.t.ahd, title: 'Spot check', countType: 'spot' });
    expect(made.body).toMatchObject({ status: true, message: 'Stock count saved as draft', data: { status: 'draft' } });
    const id = made.body.data.id;
    const started = await call(`/${id}/start`, 'nirav');
    expect(started.body).toMatchObject({ message: 'Stock count started', data: { status: 'in_progress', lines: [{ bookAtStart: 1000 }] } });
    expect((await call(`/${id}/count`, 'nirav', { counts: [{ lineId: started.body.data.lines[0].id, quantity: 995 }] })).body).toMatchObject({ message: 'Counts saved', data: { lines: [{ counted: 995, difference: -5 }] } });
    expect((await call(`/${id}/submit`, 'nirav')).body.message).toBe('Stock count submitted for review');
    expect((await call(`/${id}/complete`, 'leela', { remarks: 'checked' })).body).toMatchObject({ message: 'Stock count completed', data: { status: 'completed', reviewRemarks: 'checked' } });
    const generated = await call(`/${id}/generate-adjustment`, 'leela');
    expect(generated.body).toMatchObject({ message: 'Stock adjustment made from the count', data: { adjustment: { adjustmentType: 'audit', lines: [{ quantity: -5 }] } } });
    const read = await http().get(`/admin/stock-counts/${id}`).set('Authorization', `Bearer ${s.t.users.asha.token}`);
    expect([read.status, read.body.message]).toEqual([403, 'You do not have the right to do this (inventoryAudit_read)']);
  });
});
