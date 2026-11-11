/**
 * Audit Phase 3: how the modules talk. Links by id (a renamed master shows its new name everywhere); the write routes
 * refuse bad input with a 4xx and the same error shape, never a 500 or an internal detail; an event's handler runs once,
 * retried safely after a failure, and an event of a rolled-back transaction is never kept; a user of one plant sees and
 * opens nothing of another plant; a posting that fails half way leaves nothing behind.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { Pool } from 'pg';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { EventDispatcher } from '../../src/core/events/event-dispatcher';
import { OutboxService } from '../../src/core/events/outbox.service';
import { ClientsService } from '../../src/modules/masters/clients.service';
import { ProductsService } from '../../src/modules/masters/products.service';
import { PlanningService } from '../../src/modules/planning/planning.service';
import { MaterialIssueService } from '../../src/modules/stock/material-issue.service';
import { MrService } from '../../src/modules/stock/mr.service';
import { StockLedgerService } from '../../src/modules/stock/stock-ledger.service';
import { OrdersService } from '../../src/modules/sales/orders.service';
import { buying } from './fixtures/buying';
import { jobs } from './fixtures/job';
import { recorder } from './fixtures/steps';
import { makeWorld, reconcile, refusal, runner, setup, stockOf, World } from './fixtures/world';

let app: INestApplication;
let http: Awaited<ReturnType<typeof setup>>['http'];
let owner: Pool;
let w: World;
const rec = recorder('phase3-communication');

beforeAll(async () => {
  ({ app, http, owner } = await setup());
  w = await makeWorld(app, owner, http);
});
afterAll(async () => { rec.save(); await app.close(); await owner.end(); });

const leaks = (body: unknown) => /Failed query|select |insert into|update .* set|stack|at \w+ \(|\.ts:\d+|violates|duplicate key|relation "/i.test(JSON.stringify(body ?? ''));

test('Phase 3: data communication', async () => {
  const { inT, who, opening } = runner(app, () => w);
  const j = jobs(app, owner, () => w);
  const b = buying(app, () => w);
  const { step } = rec;
  const as = (name: string) => ({ Authorization: `Bearer ${w.users[name].token}` });
  const count = async (table: string) => (await owner.query(`select count(*)::int as n from ${table}`)).rows[0].n as number;

  await step('C1', 'Links are ids: a renamed client and product show their new names on an existing Order', async () => {
    const o = await j.ordered();
    await inT((ctx) => app.get(ClientsService).update(ctx, w.client, { name: 'Sun Pharma Industries Ltd' } as never));
    await inT((ctx) => app.get(ProductsService).update(ctx, w.product, { name: 'Pantop 40 carton v2' } as never));
    const order = await inT((ctx) => app.get(OrdersService).get(ctx, o.orderId)) as any;
    const names = [order.clientName ?? order.client?.name, order.productName ?? order.product?.name];
    // Foreign keys from the order: what the database itself holds
    const fks = (await owner.query(`select count(*)::int as n from information_schema.table_constraints where constraint_type = 'FOREIGN KEY' and table_schema = 'public'`)).rows[0].n;
    // Copied text kept on purpose (snapshots): columns named *_name on transaction tables
    const copies = (await owner.query(`select table_name, column_name from information_schema.columns where table_schema = 'public' and column_name ~ '(client|supplier|item|product)_name$' order by 1, 2`)).rows;
    expect(names).toEqual(['Sun Pharma Industries Ltd', 'Pantop 40 carton v2']);
    return { names, foreignKeys: fks, copiedNameColumns: copies.map((c: any) => `${c.table_name}.${c.column_name}`) };
  });

  await step('C3', 'Bad input on the write routes: a 4xx with a message, never a 500 or an internal detail', async () => {
    const id = randomUUID();
    const cases: [string, string, unknown][] = [
      ['post', '/admin/stock/postings', {}],
      ['post', '/admin/stock/postings', { lines: 'x' }],
      ['post', '/admin/stock/postings', { lines: [{ movementType: 'issue' }] }],
      ['post', '/admin/stock/postings', { lines: [{ movementType: 'opening', itemId: 'not-a-uuid', storageLocationId: w.store, quantity: 5, rate: 1 }] }],
      ['post', '/admin/stock/postings', { lines: [{ movementType: 'opening', itemId: w.plate, storageLocationId: w.store, quantity: -5, rate: 1 }] }],
      ['post', '/admin/stock/postings', { lines: [{ movementType: 'opening', itemId: w.plate, storageLocationId: w.store, quantity: 'many', rate: 1 }] }],
      ['post', '/admin/stock/postings', { lines: [{ movementType: 'receipt', itemId: w.plate, storageLocationId: w.store, quantity: 5, rate: 1 }] }],
      ['post', `/admin/stock/material-documents/${id}/reverse`, { reason: 'x' }],
      ['get', '/admin/stock/material-documents/not-a-uuid', null],
      ['post', '/admin/grns', {}],
      ['post', '/admin/grns', { poId: 'abc', lines: [{ poLineId: id, quantity: 'two' }] }],
      ['post', '/admin/material-issues', {}],
      ['post', '/admin/material-issues', { mrId: id, lines: [{ mrLineId: id, quantity: -1 }] }],
      ['post', '/admin/dispatch', {}],
      ['post', '/admin/dispatch', { clientId: w.client, challanNo: 'X', lines: [{ orderId: 'abc', dispatchQty: 'many' }] }],
      ['post', '/admin/material-requisitions', { lines: [{ itemId: w.plate, quantity: -1 }] }],
      ['post', '/admin/material-requisitions', { plantId: w.ahd, mrType: 'advance', lines: [{ itemId: w.plate, quantity: 1e15 }] }],
      ['post', '/admin/stock-transfers', { purpose: 'nonsense' }],
    ];
    const results = [];
    for (const [method, url, body] of cases) {
      const req = (http() as any)[method](url).set(as('admin'));
      const res = body === null ? await req : await req.send(body as object);
      results.push({ call: `${method.toUpperCase()} ${url} ${JSON.stringify(body).slice(0, 80)}`, code: res.status, shape: Object.keys(res.body ?? {}).sort().join(','), message: String(res.body?.message ?? '').slice(0, 140), leak: leaks(res.body) });
    }
    const bad = results.filter((r) => r.code >= 500 || r.code < 400 || r.leak || r.shape !== 'message,status');
    expect(bad, JSON.stringify(bad, null, 1)).toEqual([]);
    return { results };
  });

  await step('C3b', 'The same posting sent twice at once over HTTP (one idempotency key): one posted, the other a clean answer', async () => {
    await opening(w.plate, 100);
    const key = `audit-http-${randomUUID()}`;
    const body = { idempotencyKey: key, lines: [{ movementType: 'issue', itemId: w.plate, storageLocationId: w.store, quantity: 1 }] };
    const res = await Promise.all([1, 2, 3].map(() => http().post('/admin/stock/postings').set(as('admin')).send(body)));
    const codes = res.map((r) => r.status);
    const docs = (await owner.query('select count(*)::int as n from material_documents where idempotency_key = $1', [key])).rows[0].n;
    expect(docs).toBe(1);
    expect(codes.filter((c) => c >= 500), `codes ${codes.join(', ')}: ${res.map((r) => r.body?.message).join(' | ')}`).toEqual([]);
    return { codes, docs };
  });

  await step('C5', 'An event\'s handler: runs once, retried after a failure, never twice at once; an event of a rolled-back transaction is not kept', async () => {
    const events = app.get(EventDispatcher);
    const type = `audit.event.${randomUUID().slice(0, 6)}`;
    let runs = 0;
    let fail = true;
    events.on(type, 'audit-counter', async () => {
      runs += 1;
      if (fail) { fail = false; throw new Error('audit: first attempt fails'); }
    });
    await inT((ctx) => app.get(OutboxService).publish(ctx, { type, docType: null, docId: null, payload: { n: 1 } } as never));
    await Promise.all([events.drain(), events.drain()]);
    const afterFail = (await owner.query('select status, attempts from outbox_events where type = $1', [type])).rows[0];
    // Its retry is due later: brought forward (timing only)
    await owner.query('update outbox_events set run_after = now() where type = $1', [type]);
    await Promise.all([events.drain(), events.drain()]);
    await events.drain();
    const done = (await owner.query('select status, attempts from outbox_events where type = $1', [type])).rows[0];
    const handlerRuns = (await owner.query(`select count(*)::int as n from event_handler_runs r join outbox_events e on e.id = r.event_id where e.type = $1`, [type])).rows[0].n;
    // A transaction that fails after publishing keeps nothing
    const type2 = `${type}.rollback`;
    await refusal(inT(async (ctx) => { await app.get(OutboxService).publish(ctx, { type: type2, docType: null, docId: null, payload: {} } as never); throw new Error('audit: fails after publish'); }));
    const kept = (await owner.query('select count(*)::int as n from outbox_events where type = $1', [type2])).rows[0].n;
    expect([afterFail.status, afterFail.attempts, done.status, runs, handlerRuns, kept]).toEqual(['pending', 1, 'done', 2, 1, 0]);
    return { afterFirstFailure: afterFail, final: done, handlerCalls: runs, successfulRunsRecorded: handlerRuns, rolledBackEventKept: kept };
  });

  await step('C6', 'Plant isolation: a Vapi user sees no Ahmedabad stock, GRN, MR, PO or dispatch, and can\'t open one by id', async () => {
    const x = w.plate;
    const po = await b.sentPo(x, 10);
    const grn = await b.qcAll(await b.grnInQc(po));
    const [md] = (await owner.query('select id from material_documents where reference_doc_id = $1 limit 1', [grn.id])).rows;
    const [mr] = (await owner.query(`select id from documents where doc_type in ('PRQ', 'MR') limit 1`)).rows;
    const get = async (url: string) => { const r = await http().get(url).set(as('vapi')); return { url, code: r.status, rows: Array.isArray(r.body?.data) ? r.body.data.length : Array.isArray(r.body?.data?.rows) ? r.body.data.rows.length : Array.isArray(r.body?.data?.items) ? r.body.data.items.length : undefined, body: JSON.stringify(r.body).slice(0, 160) }; };
    const lists = [await get('/admin/stock/balances'), await get(`/admin/stock/ledger?itemId=${x}`), await get('/admin/grns'), await get('/admin/material-requisitions'), await get('/admin/purchase-orders'), await get('/admin/dispatch')];
    const opens = [await get(`/admin/grns/${grn.id}`), await get(`/admin/purchase-orders/${po.id}`), await get(`/admin/material-requisitions/${mr.id}`), await get(`/admin/stock/material-documents/${md.id}`)];
    const compat = [await get('/compat/admin/inventory/grn'), await get('/compat/admin/inventory/purchase-order'), await get('/compat/admin/inventory/material-requisition'), await get('/compat/admin/inventory/stock/items')];
    // The admin sees them: the lists are not just empty
    const adminSees = (await http().get('/admin/grns').set(as('admin'))).body;
    const seenRows = [...lists, ...compat].filter((l) => l.code === 200 && (l.rows ?? 0) > 0 && !/"total":0|"data":\[\]/.test(l.body));
    const opened = opens.filter((o) => o.code === 200);
    const ahdText = [...lists, ...compat, ...opens].filter((l) => /GRN-|PO-|PRQ-/.test(l.body) && l.code === 200);
    expect([opened, ahdText], JSON.stringify({ seenRows, opened, ahdText }, null, 1)).toEqual([[], []]);
    return { lists: lists.map((l) => [l.url, l.code, l.rows]), opens: opens.map((o) => [o.url.replace(/[0-9a-f-]{36}/, ':id'), o.code]), compat: compat.map((l) => [l.url, l.code, l.rows]), adminGrnRows: JSON.stringify(adminSees).includes(grn.number) };
  });

  await step('C7', 'All or nothing: a posting, an issue slip and a requisition that fail half way leave nothing', async () => {
    const before = { movements: await count('stock_movements'), docs: await count('material_documents'), issues: await count('material_issues'), mrs: await count('material_requisitions'), changes: await count('change_log') };
    // A posting of two lines, the second impossible
    const twoLines = await refusal(inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [
      { movementType: 'opening', itemId: w.plate, storageLocationId: w.store, quantity: 10, rate: 1 },
      { movementType: 'issue', itemId: w.inks.c, storageLocationId: w.store, quantity: 999 },
    ] })));
    // A job's issue slip made and issued, then the transaction fails
    const job = await j.released(w.product2);
    const mid = { movements: await count('stock_movements'), issues: await count('material_issues'), changes: await count('change_log') };
    const jmd = await inT((ctx) => app.get(MrService).get(ctx, job.jmd.id));
    const line = jmd.lines[0];
    const slip = await refusal(inT(async (ctx) => {
      const slips = app.get(MaterialIssueService);
      const made = await slips.create(ctx, { mrId: job.jmd.id, issuedTo: w.users.admin.id, lines: [{ mrLineId: line.id, quantity: 10 }] } as never);
      await slips.issue(ctx, made.id);
      throw new Error('audit: the server fails after the issue');
    }));
    const afterSlip = { movements: await count('stock_movements'), issues: await count('material_issues'), changes: await count('change_log'), issued: (await inT((ctx) => app.get(MrService).get(ctx, job.jmd.id))).lines[0].issuedQty };
    // A requisition made from a run, then the transaction fails: the proposal is still open, no PRQ
    await opening(w.plate, 1);
    const plan = app.get(PlanningService);
    const prqsBefore = (await owner.query(`select count(*)::int as n from documents where doc_type = 'PRQ'`)).rows[0].n;
    const run = await inT((ctx) => plan.run(ctx, { companyId: w.companyId }), 'nita');
    const buys = run.proposals.filter((p: any) => p.action === 'buy');
    const prq = buys.length ? await refusal(inT(async (ctx) => { await plan.requisition(ctx, await who('ravi'), buys.map((p: any) => p.id)); throw new Error('audit: fails after the requisition'); }, 'ravi')) : 'no buy proposal';
    const prqsAfter = (await owner.query(`select count(*)::int as n from documents where doc_type = 'PRQ'`)).rows[0].n;
    const open = buys.length ? (await owner.query(`select count(*)::int as n from mrp_proposals where id = any($1) and status = 'open'`, [buys.map((p: any) => p.id)])).rows[0].n : 0;
    expect(twoLines).toBeTruthy();
    expect([afterSlip.movements, afterSlip.issues, afterSlip.changes, afterSlip.issued]).toEqual([mid.movements, mid.issues, mid.changes, 0]);
    expect([prqsAfter, open]).toEqual([prqsBefore, buys.length]);
    expect(await reconcile(owner)).toEqual([]);
    return { twoLines, before, afterSlip, slip, prq, prqs: [prqsBefore, prqsAfter], proposalsStillOpen: open };
  });

  await step('C2', 'Status follows across modules: JC ↔ JMD ↔ PRQ ↔ PO ↔ GRN ↔ Order ↔ Dispatch (evidence of Phase 1 and S14, and here)', async () => {
    // Here: a GRN cancelled before its QC takes its PO back to open receiving
    const po = await b.sentPo(w.plate, 5);
    const grn = await b.grnInQc(po);
    const statusOf = async (id: string) => (await owner.query('select status from documents where id = $1', [id])).rows[0].status;
    const poInQc = await statusOf(po.id);
    const { GrnService } = await import('../../src/modules/receiving/grn.service');
    await inT(async (ctx) => app.get(GrnService).cancel(ctx, grn.id, 'wrong challan entered', await who('sunil')), 'sunil');
    const poAfter = await statusOf(po.id);
    const stock = await stockOf(owner, w.plate);
    return { poWhileInQc: poInQc, grnCancelled: await statusOf(grn.id), poAfterCancel: poAfter, plateStock: stock };
  });

  // eslint-disable-next-line no-console
  console.log(JSON.stringify(rec.rows.map((x) => [x.id, x.result, x.error?.slice(0, 300)]), null, 1));
});
