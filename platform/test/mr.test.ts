/**
 * MRs on the database, with real users: making and editing, reservations (oldest job first, advance MRs reserve
 * nothing, only usable stock counts), line-by-line review with frozen figures, held lines decided later, send for
 * RFQ, cancel, issue against the line's own reservation, and outflows refused beyond free stock; an advance
 * purchase's purpose, the HSN code of each line, the same item twice, a rejection accepted by the requester, and the
 * projected stock frozen with each decision.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { AccessService } from '../src/core/authz/access.service';
import { DocumentTypeRegistry } from '../src/core/documents/document-types';
import { DocumentService } from '../src/core/documents/documents.service';
import { defineLifecycle } from '../src/core/documents/lifecycle';
import { DomainError } from '../src/core/domain-error';
import { OrgService } from '../src/core/org/org.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { Ctx, DbService } from '../src/db/db.service';
import { AuthService } from '../src/modules/auth/auth.service';
import { MrInput, MrService, PURPOSE_REQUIRED } from '../src/modules/inventory/mr.service';
import { StockLedgerService } from '../src/modules/inventory/stock-ledger.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let db: DbService;
let mrs: MrService;
let ledger: StockLedgerService;
let t: {
  tenantId: string; companyId: string; ahd: string; vapi: string; store: string; floor: string; qc: string; scrap: string; vapiStore: string;
  paper: string; ink: string; users: Record<string, { id: string; token: string }>;
};

const as = (name: string | null) => ({ tenantId: t.tenantId, userId: name ? t.users[name].id : null });
const inT = <T>(work: (ctx: Ctx) => Promise<T>, name: string | null = null) => db.inContext(as(name), work);
const who = (name: string) => app.get(AuthService).principal(t.users[name].token);
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => (e instanceof DomainError ? e.message : e.cause?.message || e.message));

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  db = app.get(DbService);
  mrs = app.get(MrService);
  ledger = app.get(StockLedgerService);
  app.get(DocumentTypeRegistry).register({ type: 'TJOB', label: 'Job', numberPattern: 'JC-{#}', readRights: ['jobcardgenerate_read'], lifecycle: defineLifecycle({ initial: 'open', closed: ['done'], actions: { finish: { from: ['open'], to: 'done' } } }) });
});

afterAll(async () => {
  await app.close();
  await owner.end();
});

beforeEach(async () => {
  await owner.query(`truncate table ${(await owner.query(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname = 'public'`)).rows[0].t} restart identity cascade`);
  const [{ id: tenantId }] = (await owner.query(`insert into tenants (code, name) values ('acme', 'Acme') returning id`)).rows;
  const org = app.get(OrgService);
  const made = await db.inContext({ tenantId }, async (ctx) => {
    const c = await org.createCompany(ctx, { code: 'ACME', name: 'Acme' });
    const ahd = await org.createPlant(ctx, { companyId: c.id, code: 'AHD', name: 'Ahmedabad' });
    const vapi = await org.createPlant(ctx, { companyId: c.id, code: 'VAPI', name: 'Vapi' });
    const loc = (plantId: string, code: string, name: string, kind = 'store') => org.createStorageLocation(ctx, { plantId, code, name, kind });
    const items = app.get(ItemsService);
    return {
      companyId: c.id, ahd: ahd.id, vapi: vapi.id,
      store: (await loc(ahd.id, 'STORE', 'Main store')).id, floor: (await loc(ahd.id, 'FLOOR', 'Press floor', 'production')).id,
      qc: (await loc(ahd.id, 'QC', 'QC area', 'quarantine')).id, scrap: (await loc(ahd.id, 'SCRAP', 'Scrap yard', 'scrap')).id,
      vapiStore: (await loc(vapi.id, 'STORE', 'Vapi store')).id,
      paper: (await items.create(ctx, { itemType: 'paper', hsnCode: '4810', attributes: { quality: 'Art Card', gsm: 300, mill: 'ITC', widthIn: 23, lengthIn: 36 } })).id,
      ink: (await items.create(ctx, { itemType: 'ink', name: 'Process Cyan' })).id,
    };
  });
  const hash = await bcrypt.hash('pw', 4);
  const role = async (name: string, perms: string[]) => (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [tenantId, name, perms])).rows[0].id;
  const roles = {
    store: await role('Store', ['materialRequisition_create', 'materialRequisition_update', 'materialRequisition_read', 'stock_post', 'stock_read']),
    approver: await role('MR approver', ['materialRequisition_approve', 'materialRequisition_read']),
    approverOwn: await role('MR approver (own)', ['materialRequisition_approve', 'materialRequisition_approve_own', 'materialRequisition_create', 'materialRequisition_update', 'materialRequisition_read']),
  };
  const users: Record<string, { id: string; token: string }> = {};
  for (const [name, roleId] of [['ravi', roles.store], ['meena', roles.approver], ['kiran', roles.approverOwn]] as const) {
    const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [tenantId, name, hash])).rows;
    await db.inContext({ tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId: made.ahd }));
    users[name] = { id, token: (await http().post('/admin/auth/login').send({ userName: name, password: 'pw' })).body.accessToken };
  }
  t = { tenantId, ...made, users };
});

const job = () => inT(async (ctx) => { const id = randomUUID(); await app.get(DocumentService).register(ctx, { id, docType: 'TJOB', companyId: t.companyId, plantId: t.ahd }); return id; });
const raise = (input: Partial<MrInput>, by = 'ravi') => inT((ctx) => mrs.create(ctx, { mrType: 'job', plantId: t.ahd, ...input }), by);
const submit = (id: string, by = 'ravi') => inT((ctx) => mrs.submit(ctx, id), by);
const review = async (id: string, decisions: Parameters<MrService['review']>[3], by = 'meena') => inT(async (ctx) => mrs.review(ctx, await who(by), id, decisions), by);
const figures = async (id: string) => (await inT((ctx) => mrs.figures(ctx, id))).map((f) => f.figures);
const stock = (quantity: number, storageLocationId = t.store, extra = {}) => inT((ctx) => ledger.post(ctx, { lines: [{ movementType: 'opening', itemId: t.paper, storageLocationId, quantity, rate: 10, ...extra }] }));
const paperLine = (quantity: number, extra = {}) => ({ itemId: t.paper, quantity, ...extra });

describe('making and editing an MR', () => {
  test('a job MR: numbered, in the job\'s document flow, quantities in stock units; checks on what it asks', async () => {
    const jobId = await job();
    const mr = await raise({ jobDocId: jobId, lines: [paperLine(5, { uom: 'Ream' }), { itemId: t.ink, quantity: 2 }] });
    expect(mr).toMatchObject({ number: expect.stringMatching(/^MR-\d{4}-0001$/), status: 'draft', mrType: 'job' });
    expect(mr.lines.map((l) => [l.itemName, l.quantity, l.uom, l.entryQuantity, l.entryUom])).toEqual([['Art Card - 300 GSM - ITC', 2500, 'Sheets', 5, 'Ream'], ['Process Cyan', 2, 'Kg', 2, 'Kg']]);
    const flow = await inT((ctx) => app.get(DocumentService).flow(ctx, jobId));
    expect(flow.map((f) => [f.docType, f.relation])).toEqual([['MR', 'material_for']]);

    expect(await refusal(raise({ lines: [paperLine(10)] }))).toBe('A job MR is for a job: which one?');
    expect(await refusal(raise({ mrType: 'advance', lines: [paperLine(10)] }))).toBe('An advance purchase needs its purpose: why is it bought ahead? (price_increase, bulk_discount, safety_stock, long_lead_time, reorder_level, other)');
    expect(await refusal(raise({ jobDocId: jobId, lines: [paperLine(10), paperLine(20)] }))).toBe('Line 2 repeats line 1 (same item and specification): change the quantity there instead');
    // The same item with another specification is a different line
    expect((await raise({ jobDocId: jobId, lines: [paperLine(10, { specification: '23x36' }), paperLine(20, { specification: '20x30' })] })).lines).toHaveLength(2);
    expect(await refusal(raise({ jobDocId: jobId, requiredBy: '2020-01-01', lines: [paperLine(10)] }))).toBe('Required by can\'t be in the past (2020-01-01)');
  });

  test('edit only as a draft or after a rejection; waiting for review it is the approver\'s; resubmitted lines start undecided', async () => {
    const mr = await raise({ jobDocId: await job(), lines: [paperLine(100)] });
    // The line edited with its id keeps it
    const edited = await inT((ctx) => mrs.update(ctx, mr.id, { lines: [paperLine(120, { id: mr.lines[0].id })], remarks: 'urgent' }), 'ravi');
    expect(edited.lines[0]).toMatchObject({ id: mr.lines[0].id, quantity: 120 });
    expect(await refusal(inT((ctx) => mrs.update(ctx, mr.id, { lines: [paperLine(1, { id: randomUUID() })] })))).toBe('A line is not on this MR');
    await submit(mr.id);
    expect(await refusal(inT((ctx) => mrs.update(ctx, mr.id, { lines: [paperLine(150)] })))).toBe(`${mr.number} is waiting for review: to change it, the approver rejects it`);
    await review(mr.id, [{ lineId: mr.lines[0].id, decision: 'reject', reason: 'wrong GSM' }]);
    const rejected = await inT((ctx) => mrs.get(ctx, mr.id));
    expect([rejected.status, rejected.lines[0].decision]).toEqual(['rejected', 'rejected']);
    await inT((ctx) => mrs.update(ctx, mr.id, { lines: [paperLine(150)] }), 'ravi');
    const again = await submit(mr.id);
    expect([again.status, again.lines[0].decision, again.lines[0].quantity]).toEqual(['pending_approval', 'pending', 150]);
    const history = (await owner.query(`select action, changes from change_log where doc_id = $1 order by seq`, [mr.id])).rows.map((r) => [r.action, r.changes.map((c: { field: string }) => c.field)]);
    expect(history).toEqual([
      ['create', ['status', 'number']], ['update', ['remarks', 'lines']], ['transition', ['status']], ['update', ['line 1']],
      ['transition', ['status']], ['update', ['lines']], ['transition', ['status']],
    ]);
  });
});

describe('reservations', () => {
  test('approved job MR lines reserve, by the date the job needs it, then approval time; pending, held, advance and draft lines reserve nothing; quarantine stock is not usable', async () => {
    await stock(1000);
    await stock(300, t.qc, { stockType: 'quality' });
    const day = (n: number) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const a = await raise({ jobDocId: await job(), requiredBy: day(10), lines: [paperLine(600)] });
    const b = await raise({ jobDocId: await job(), requiredBy: day(3), lines: [paperLine(700)] });
    const c = await raise({ jobDocId: await job(), lines: [paperLine(200)] });
    const held = await raise({ jobDocId: await job(), requiredBy: day(1), lines: [paperLine(100)] });
    const adv = await raise({ mrType: 'advance', purposeCategory: 'bulk_discount', purpose: 'bulk rate this month', lines: [paperLine(500)] });
    for (const mr of [a, b, c, held, adv]) await submit(mr.id);
    const draft = await raise({ jobDocId: await job(), lines: [paperLine(50)] });
    // Submitted, not approved yet: nothing reserved
    expect((await figures(a.id))[0]).toMatchObject({ reserved: 0, free: 1000 });
    // Approved first, needed later: A gets what B (needed sooner) leaves; C (no date) after both
    await review(a.id, [{ lineId: a.lines[0].id, decision: 'approve' }]);
    expect((await figures(a.id))[0]).toMatchObject({ reserved: 600, free: 400 });
    await review(b.id, [{ lineId: b.lines[0].id, decision: 'approve' }]);
    await review(c.id, [{ lineId: c.lines[0].id, decision: 'approve' }]);
    await review(held.id, [{ lineId: held.lines[0].id, decision: 'hold' }]);
    expect((await figures(b.id))[0]).toMatchObject({ stillToIssue: 700, reserved: 700, short: 0 });
    expect((await figures(a.id))[0]).toMatchObject({ reserved: 300, free: 0, available: 300, short: 300 });
    expect((await figures(c.id))[0]).toMatchObject({ reserved: 0, short: 200 });
    expect((await figures(held.id))[0]).toMatchObject({ reserved: 0 });
    // An advance purchase buys its full quantity
    expect((await figures(adv.id))[0]).toMatchObject({ reserved: 0, available: 0, short: 500, toRfq: 500 });
    expect((await figures(draft.id))[0]).toMatchObject({ reserved: 0, free: 0, toRfq: 50 });
  });
  test('outflows take only free stock (the refusal names the MRs); an issue may take its own line\'s reservation', async () => {
    await stock(1000);
    const a = await raise({ jobDocId: await job(), lines: [paperLine(600)] });
    const b = await raise({ jobDocId: await job(), lines: [paperLine(300)] });
    const pending = await raise({ jobDocId: await job(), lines: [paperLine(50)] });
    for (const mr of [a, b, pending]) await submit(mr.id);
    await review(a.id, [{ lineId: a.lines[0].id, decision: 'approve' }]);
    await review(b.id, [{ lineId: b.lines[0].id, decision: 'approve' }]);
    // 100 free (the pending MR reserves nothing)
    const scrap = (quantity: number) => inT((ctx) => ledger.post(ctx, { lines: [{ movementType: 'scrap', itemId: t.paper, storageLocationId: t.store, quantity }] }));
    expect(await refusal(scrap(150))).toBe(`Only 100 Sheets of Art Card - 300 GSM - ITC can be taken here: 900 Sheets are reserved for ${a.number}, ${b.number}`);
    await scrap(100);
    // To quarantine is out of usable stock; to the press floor (production) stays usable
    const move = (to: string, quantity: number) => inT((ctx) => ledger.post(ctx, { lines: [{ movementType: 'transfer', itemId: t.paper, storageLocationId: t.store, quantity, toStorageLocationId: to }] }));
    expect(await refusal(move(t.qc, 10))).toMatch(/^Only 0 Sheets .* reserved for/);
    await move(t.floor, 200);

    const issue = (mrId: string, lineId: string, quantity: number, from = t.store) => inT(async (ctx) => mrs.issue(ctx, { mrId, lineId, storageLocationId: from, quantity }, await who('ravi')), 'ravi');
    const done = await issue(a.id, a.lines[0].id, 600);
    expect(done.mr.lines[0]).toMatchObject({ issuedQty: 600, stillToIssue: 0 });
    // Still waiting for review: its line can't be issued yet
    expect(await refusal(issue(pending.id, pending.lines[0].id, 10))).toBe(`${pending.number} is pending approval: stock is issued to an approved MR`);
    // Everything approved issued: fulfilled by itself (SAP: final issue), nothing more goes to it
    expect(done.mr.status).toBe('fulfilled');
    expect(await refusal(issue(a.id, a.lines[0].id, 1))).toBe(`${a.number} is fulfilled: everything approved on it is issued`);
    // B issued part and closed by hand with its reason (the job needed less): its reservation is free again
    await issue(b.id, b.lines[0].id, 100);
    expect(await refusal(inT((ctx) => mrs.close(ctx, b.id, 'no')))).toBe(`The reason to close ${b.number} needs at least 5 characters`);
    const closed = await inT((ctx) => mrs.close(ctx, b.id, 'job ran with fewer sheets'));
    expect([closed.status, closed.lines[0].issuedQty]).toEqual(['closed', 100]);
    expect((await figures(b.id))[0]).toMatchObject({ stillToIssue: 0, reserved: 0, toRfq: 0 });
    expect(await inT((ctx) => ledger.reconcile(ctx))).toEqual([]);
  });
});

describe('review', () => {
  test('line by line: approve less (reason), hold, reject (reason); the MR approved; figures frozen at the decision; the held line decided later', async () => {
    await stock(400);
    const mr = await raise({ jobDocId: await job(), lines: [paperLine(700), { itemId: t.ink, quantity: 5 }, paperLine(50, { specification: 'spare' })] });
    await submit(mr.id);
    const [paper, ink, spare] = mr.lines.map((l) => l.id);
    expect(await refusal(review(mr.id, [{ lineId: paper, decision: 'approve', quantity: 500 }, { lineId: ink, decision: 'hold' }, { lineId: spare, decision: 'reject', reason: 'not needed' }])))
      .toBe('Line 1: a reason is required to approve less than asked');
    expect(await refusal(review(mr.id, [{ lineId: paper, decision: 'approve' }]))).toBe('Every line needs a decision (line 2, 3 has none)');
    const after = await review(mr.id, [
      { lineId: paper, decision: 'approve', quantity: 500, reason: 'job needs 500' },
      { lineId: ink, decision: 'hold' },
      { lineId: spare, decision: 'reject', reason: 'not needed' },
    ]);
    expect(after.status).toBe('approved');
    expect(after.lines.map((l) => [l.decision, l.approvedQty])).toEqual([['approved', 500], ['held', null], ['rejected', null]]);
    // 700 asked, 400 in stock; approved 500 → 100 to buy, kept with the decision as the reviewer saw it decided (the
    // current app's stockAtReview: the approved quantity against the stock); the held line keeps the need it was held on
    expect(after.lines[0].atReview).toMatchObject({ available: 400, toRfq: 100 });
    expect(after.lines[1].atReview).not.toBeNull();
    expect((await figures(mr.id))[0]).toMatchObject({ stillToIssue: 500, toRfq: 100 });

    expect(await refusal(review(mr.id, [{ lineId: paper, decision: 'reject', reason: 'x' }]))).toBe('Line 1 is already approved');
    const later = await review(mr.id, [{ lineId: ink, decision: 'approve' }]);
    expect(later.lines[1].decision).toBe('approved');
  });

  test('only holds → under review; all rejected → rejected; the reviewer can\'t decide their own MR without the _own right', async () => {
    const mr = await raise({ jobDocId: await job(), lines: [paperLine(10), { itemId: t.ink, quantity: 1 }] });
    await submit(mr.id);
    expect((await review(mr.id, [{ lineId: mr.lines[0].id, decision: 'hold' }, { lineId: mr.lines[1].id, decision: 'hold' }])).status).toBe('under_review');
    expect((await review(mr.id, [{ lineId: mr.lines[0].id, decision: 'reject', reason: 'job dropped' }, { lineId: mr.lines[1].id, decision: 'reject', reason: 'not needed' }])).status).toBe('rejected');

    const kirans = await raise({ jobDocId: await job(), lines: [paperLine(10)] }, 'kiran');
    await submit(kirans.id, 'kiran');
    expect((await review(kirans.id, [{ lineId: kirans.lines[0].id, decision: 'approve' }], 'kiran')).status).toBe('approved'); // holds _own
    const meenasJob = await job();
    const meenas = await inT((ctx) => mrs.create(ctx, { mrType: 'job', plantId: t.ahd, jobDocId: meenasJob, lines: [paperLine(10)] }), 'meena');
    await submit(meenas.id, 'meena');
    expect(await refusal(review(meenas.id, [{ lineId: meenas.lines[0].id, decision: 'approve' }], 'meena'))).toBe(`${meenas.number} is your own: deciding it needs the right materialRequisition_approve_own`);
  });
});

describe('the review\'s note', () => {
  const lastUpdate = async (id: string) => (await owner.query(`select reason from change_log where doc_id = $1 and action = 'update' order by seq desc limit 1`, [id])).rows[0]?.reason ?? null;

  test('the current app\'s words: approved for less, on hold, rejected (in the order decided), after the reviewer\'s own comment; a rejection keeps it as its reason', async () => {
    const mr = await raise({ jobDocId: await job(), lines: [paperLine(2000), { itemId: t.ink, quantity: 1 }, paperLine(10, { specification: 'spare' })] });
    await submit(mr.id);
    const [paper, ink, spare] = mr.lines.map((l) => l.id);
    await review(mr.id, [
      { lineId: paper, decision: 'approve', quantity: 1800, reason: 'one run less this month' }, { lineId: ink, decision: 'hold' }, { lineId: spare, decision: 'reject', reason: 'not needed now' },
    ]);
    expect(await lastUpdate(mr.id)).toBe('Approved for less: Art Card - 300 GSM - ITC 1800 of 2000 Sheets (one run less this month). On hold: Process Cyan. Rejected: Art Card - 300 GSM - ITC (not needed now)');
    // The held line approved as asked later: nothing to say
    await review(mr.id, [{ lineId: ink, decision: 'approve' }]);
    expect(await lastUpdate(mr.id)).toBeNull();

    // The reviewer's own comment first, then the summary; everything rejected: the rejection's reason is the note
    const other = await raise({ jobDocId: await job(), lines: [paperLine(10), { itemId: t.ink, quantity: 1 }] });
    await submit(other.id);
    const rejected = await inT(async (ctx) => mrs.review(ctx, await who('meena'), other.id, [
      { lineId: other.lines[0].id, decision: 'reject', reason: 'job dropped' }, { lineId: other.lines[1].id, decision: 'reject', reason: 'ink at the press' },
    ], '  checked with the planner  '), 'meena');
    expect(rejected.status).toBe('rejected');
    const note = 'checked with the planner · Rejected: Art Card - 300 GSM - ITC (job dropped); Process Cyan (ink at the press)';
    expect(await lastUpdate(other.id)).toBe(note);
    const decided = (await owner.query(`select d.decision, d.comment from approval_decisions d join approval_requests r on r.id = d.request_id where r.doc_id = $1`, [other.id])).rows;
    expect(decided).toEqual([{ decision: 'reject', comment: note }]);
    const transition = (await owner.query(`select reason from change_log where doc_id = $1 and action = 'transition' order by seq desc limit 1`, [other.id])).rows[0];
    expect(transition.reason).toBe(note);

    // Over the API: the comment beside the decisions; approved as asked, the approval keeps the comment alone
    const api = await raise({ jobDocId: await job(), lines: [paperLine(10)] });
    await submit(api.id);
    const asMeena = { Authorization: `Bearer ${t.users.meena.token}` };
    const tooLong = await http().post(`/admin/material-requisitions/${api.id}/review`).set(asMeena).send({ decisions: [{ lineId: api.lines[0].id, decision: 'approve' }], comment: 'x'.repeat(2001) });
    expect([tooLong.status, tooLong.body.message]).toEqual([422, 'The comment is at most 2000 characters']);
    const ok = await http().post(`/admin/material-requisitions/${api.id}/review`).set(asMeena).send({ decisions: [{ lineId: api.lines[0].id, decision: 'approve' }], comment: 'fine' });
    expect([ok.status, ok.body.data.status]).toEqual([201, 'approved']);
    expect(await lastUpdate(api.id)).toBe('fine');
    expect((await owner.query(`select d.comment from approval_decisions d join approval_requests r on r.id = d.request_id where r.doc_id = $1`, [api.id])).rows).toEqual([{ comment: 'fine' }]);
  });
});

describe('send for RFQ and cancel', () => {
  test('only lines with something to buy are sent; a covered MR has nothing to send; an approved MR cancelled only with nothing issued', async () => {
    await stock(100);
    const covered = await raise({ jobDocId: await job(), lines: [paperLine(80)] });
    const short = await raise({ jobDocId: await job(), lines: [paperLine(300), { itemId: t.ink, quantity: 3 }] });
    for (const m of [covered, short]) { await submit(m.id); await review(m.id, m.lines.map((l) => ({ lineId: l.id, decision: 'approve' as const }))); }
    const sendFor = async (id: string) => inT(async (ctx) => mrs.sendForRfq(ctx, await who('meena'), id), 'meena');
    expect(await refusal(sendFor(covered.id))).toBe(`Nothing to buy on ${covered.number}: stock covers the approved lines`);
    const sent = await sendFor(short.id);
    expect(sent.lines.every((l) => l.sentForRfqAt)).toBe(true);
    expect(await refusal(sendFor(short.id))).toBe(`Nothing to buy on ${short.number}: no approved line is waiting to be sent`);

    // An approved MR is cancelled while nothing is issued to it and no RFQ for it is open (the current app); with
    // stock issued it is closed instead
    await inT(async (ctx) => mrs.issue(ctx, { mrId: covered.id, lineId: covered.lines[0].id, storageLocationId: t.store, quantity: 1 }, await who('ravi')), 'ravi');
    expect(await refusal(inT((ctx) => mrs.cancel(ctx, covered.id, 'job dropped by the client')))).toBe(`${covered.number} has stock issued to it: close it instead (what was issued stays issued)`);
    expect((await inT((ctx) => mrs.cancel(ctx, short.id, 'job dropped by the client'))).status).toBe('cancelled');
    expect(await refusal(inT((ctx) => mrs.cancel(ctx, short.id, 'again')))).toMatch(/needs at least 5 characters|is cancelled/);
    const draft = await raise({ jobDocId: await job(), lines: [paperLine(5)] });
    expect(await refusal(inT((ctx) => mrs.cancel(ctx, draft.id, '')))).toBe(`A reason is required to cancel ${draft.number}`);
    expect((await inT((ctx) => mrs.cancel(ctx, draft.id, 'raised twice'))).status).toBe('cancelled');
  });
});

describe('API and rights by plant', () => {
  test('Ravi raises and submits MRs for Ahmedabad, not for Vapi; the MR page shows live figures beside the frozen ones', async () => {
    const api = (path: string, body?: object) => (body ? http().post(`/admin/material-requisitions${path}`).send(body) : http().get(`/admin/material-requisitions${path}`)).set('Authorization', `Bearer ${t.users.ravi.token}`);
    const jobId = await job();
    const made = await api('', { mrType: 'job', plantId: t.ahd, jobDocId: jobId, lines: [{ itemId: t.paper, quantity: 200 }] });
    expect(made.body).toMatchObject({ status: true, message: 'MR saved as draft', data: { status: 'draft', lines: [{ quantity: 200, figures: { toRfq: 200 } }] } });
    expect((await api(`/${made.body.data.id}/submit`, {})).body.data.status).toBe('pending_approval');
    const vapi = await api('', { mrType: 'job', plantId: t.vapi, jobDocId: jobId, lines: [{ itemId: t.paper, quantity: 10 }] });
    expect([vapi.status, vapi.body.message]).toEqual([403, 'You do not have the right to raise an MR for this company / plant (materialRequisition_create)']);
  });
});

describe('purpose, HSN and the same item twice', () => {
  test('an advance purchase says why (a category; "other" with its text) while the plant\'s setting is on; only an advance purchase has one; changed while a draft, in its history', async () => {
    const advance = (extra: Partial<MrInput>) => raise({ mrType: 'advance', lines: [paperLine(100)], ...extra });
    expect(await refusal(advance({ purposeCategory: 'cheap' }))).toBe('The purpose category is one of: price_increase, bulk_discount, safety_stock, long_lead_time, reorder_level, other');
    expect(await refusal(advance({ purposeCategory: 'other' }))).toBe('Purpose "other": say what it is in the purpose');
    expect(await refusal(raise({ jobDocId: await job(), purposeCategory: 'bulk_discount', lines: [paperLine(1)] }))).toBe('Only an advance purchase has a purpose category');
    const mr = await advance({ purposeCategory: 'other', purpose: 'trial run for a new client' });
    expect([mr.purposeCategory, mr.purpose]).toEqual(['other', 'trial run for a new client']);
    const edited = await inT((ctx) => mrs.update(ctx, mr.id, { purposeCategory: 'price_increase', purpose: 'mill price rise from 1 Nov' }), 'ravi');
    expect([edited.purposeCategory, edited.purpose]).toEqual(['price_increase', 'mill price rise from 1 Nov']);
    const change = (await owner.query(`select changes from change_log where doc_id = $1 and action = 'update'`, [mr.id])).rows[0].changes;
    expect(change).toEqual([{ field: 'purposeCategory', from: 'other', to: 'price_increase' }, { field: 'purpose', from: 'trial run for a new client', to: 'mill price rise from 1 Nov' }]);
    expect(await refusal(inT((ctx) => mrs.update(ctx, mr.id, { purposeCategory: null })))).toMatch(/^An advance purchase needs its purpose/);

    // The setting off at Ahmedabad: no purpose needed there; Vapi still needs one
    await inT((ctx) => app.get(SettingsService).set(ctx, PURPOSE_REQUIRED, false, { plantId: t.ahd }));
    expect((await advance({})).purposeCategory).toBeNull();
    expect(await refusal(raise({ mrType: 'advance', plantId: t.vapi, lines: [paperLine(1)] }))).toMatch(/^An advance purchase needs its purpose/);
  });

  test('each line keeps its item\'s HSN code of the moment it was made: a line kept by its id keeps it, a new line (or another item) takes the item\'s', async () => {
    const items = app.get(ItemsService);
    const mr = await raise({ jobDocId: await job(), lines: [paperLine(100), { itemId: t.ink, quantity: 2 }] });
    expect(mr.lines.map((l) => l.hsnCode)).toEqual(['4810', null]);
    await inT((ctx) => items.update(ctx, t.paper, { hsnCode: '48101900' }));
    await inT((ctx) => items.update(ctx, t.ink, { hsnCode: '3215' }));
    expect((await inT((ctx) => mrs.get(ctx, mr.id))).lines.map((l) => l.hsnCode)).toEqual(['4810', null]);
    const edited = await inT((ctx) => mrs.update(ctx, mr.id, { lines: [paperLine(120, { id: mr.lines[0].id }), { itemId: t.ink, quantity: 3 }] }));
    expect(edited.lines.map((l) => [l.quantity, l.hsnCode])).toEqual([[120, '4810'], [3, '3215']]);
    const swapped = await inT((ctx) => mrs.update(ctx, mr.id, { lines: [{ id: edited.lines[0].id, itemId: t.ink, quantity: 1 }] }));
    expect(swapped.lines.map((l) => [l.id, l.hsnCode])).toEqual([[edited.lines[0].id, '3215']]);
  });

  test('the same item + specification twice is refused on create, edit and submit, spaces and case aside', async () => {
    const jobId = await job();
    const repeat = 'Line 2 repeats line 1 (same item and specification): change the quantity there instead';
    expect(await refusal(raise({ jobDocId: jobId, lines: [paperLine(10, { specification: 'Spare' }), paperLine(5, { specification: '  spare ' })] }))).toBe(repeat);
    const mr = await raise({ jobDocId: jobId, lines: [paperLine(10, { specification: 'Spare' })] });
    expect(await refusal(inT((ctx) => mrs.update(ctx, mr.id, { lines: [paperLine(10, { id: mr.lines[0].id, specification: 'Spare' }), paperLine(3, { specification: 'SPARE' })] })))).toBe(repeat);
    // A line saved another way (the database's own index compares the text exactly): refused at submit
    await owner.query(`insert into mr_lines (tenant_id, mr_id, line_no, item_id, specification, quantity, entry_quantity, entry_uom) values ($1, $2, 2, $3, 'spare', 4, 4, 'Sheets')`, [t.tenantId, mr.id, t.paper]);
    expect(await refusal(submit(mr.id))).toBe(repeat);
    expect((await inT((ctx) => mrs.get(ctx, mr.id))).status).toBe('draft');
  });
});

describe('accepting a rejected line', () => {
  const accept = (id: string, lineIds: string[], by = 'ravi') => inT((ctx) => mrs.acceptRejection(ctx, id, lineIds), by);

  test('the requester accepts a rejected line of an approved MR: it stops waiting for them, once, with its history; it needs nothing and is never decided again', async () => {
    await stock(500);
    const mr = await raise({ jobDocId: await job(), lines: [paperLine(200), { itemId: t.ink, quantity: 2 }] });
    await submit(mr.id);
    const [paper, ink] = mr.lines.map((l) => l.id);
    const reviewed = await review(mr.id, [{ lineId: paper, decision: 'approve' }, { lineId: ink, decision: 'reject', reason: 'ink in stock at the press' }]);
    expect([reviewed.status, reviewed.rejectedOpen, reviewed.lines.map((l) => l.rejectionOpen)]).toEqual(['approved', 1, [false, true]]);
    // The line's rejection trail (the current app's rejectionLog): rejected, by whom and why
    expect(reviewed.lines.map((l) => l.rejectionLog.map((e) => [e.event, e.by, e.reason]))).toEqual([[], [['rejected', t.users.meena.id, 'ink in stock at the press']]]);
    expect(await refusal(accept(mr.id, [paper]))).toBe('Line 1 (Art Card - 300 GSM - ITC) is not a rejected line waiting for you');

    const done = await accept(mr.id, [ink]);
    expect([done.status, done.rejectedOpen, done.lines[1].decision, done.lines[1].rejectionOpen, done.lines[1].rejectionAcceptedBy]).toEqual(['approved', 0, 'rejected', false, t.users.ravi.id]);
    expect(done.lines[1].rejectionAcceptedAt).toBeInstanceOf(Date);
    expect(done.lines[1].rejectionLog.map((e) => [e.event, e.by])).toEqual([['rejected', t.users.meena.id], ['accepted', t.users.ravi.id]]);
    expect(done.lines[1].rejectionLog[1].at).toEqual(done.lines[1].rejectionAcceptedAt);
    const last = (await owner.query(`select action, changes, reason, user_id from change_log where doc_id = $1 order by seq desc limit 1`, [mr.id])).rows[0];
    expect(last).toEqual({ action: 'update', changes: [{ field: 'line 2', from: 'rejected', to: 'rejection accepted' }], reason: 'Rejection accepted: Process Cyan', user_id: t.users.ravi.id });
    expect(await refusal(accept(mr.id, [ink]))).toBe('Line 2 (Process Cyan) is not a rejected line waiting for you');
    expect(await refusal(review(mr.id, [{ lineId: ink, decision: 'approve' }]))).toBe('Line 2 is already rejected');
    expect((await figures(mr.id))[1]).toMatchObject({ stillToIssue: 0, toRfq: 0 });
    // Everything approved issued: fulfilled
    const issued = await inT(async (ctx) => mrs.issue(ctx, { mrId: mr.id, lineId: paper, storageLocationId: t.store, quantity: 200 }, await who('ravi')), 'ravi');
    expect(issued.mr.status).toBe('fulfilled');
  });

  test('only on an approved, open MR; an open rejection does not hold the MR from being fulfilled (nothing waits then); over the API with the MR update right', async () => {
    await stock(100);
    const all = await raise({ jobDocId: await job(), lines: [paperLine(10)] });
    await submit(all.id);
    await review(all.id, [{ lineId: all.lines[0].id, decision: 'reject', reason: 'job dropped' }]);
    expect(await refusal(accept(all.id, [all.lines[0].id]))).toBe(`${all.number} is rejected: a rejection is accepted on an approved, open MR (a rejected MR is edited and submitted again)`);

    const mr = await raise({ jobDocId: await job(), lines: [paperLine(50), { itemId: t.ink, quantity: 1 }] });
    await submit(mr.id);
    await review(mr.id, [{ lineId: mr.lines[0].id, decision: 'approve' }, { lineId: mr.lines[1].id, decision: 'reject', reason: 'not this job' }]);
    const api = (path: string, body: object, as = 'ravi') => http().post(`/admin/material-requisitions/${mr.id}${path}`).send(body).set('Authorization', `Bearer ${t.users[as].token}`);
    const refused = await api('/accept-rejection', { lineIds: [mr.lines[1].id] }, 'meena');
    expect([refused.status, refused.body.message]).toEqual([403, 'You do not have the right to do this (materialRequisition_update)']);
    const accepted = await api('/accept-rejection', { lineIds: [mr.lines[1].id] });
    expect(accepted.body).toMatchObject({ status: true, message: 'Rejection accepted', data: { rejectedOpen: 0, lines: [{ rejectionOpen: false }, { rejectionOpen: false, decision: 'rejected' }] } });

    const open = await raise({ jobDocId: await job(), lines: [paperLine(50), { itemId: t.ink, quantity: 1 }] });
    await submit(open.id);
    await review(open.id, [{ lineId: open.lines[0].id, decision: 'approve' }, { lineId: open.lines[1].id, decision: 'reject', reason: 'not this job' }]);
    const issued = await inT(async (ctx) => mrs.issue(ctx, { mrId: open.id, lineId: open.lines[0].id, storageLocationId: t.store, quantity: 50 }, await who('ravi')), 'ravi');
    expect([issued.mr.status, issued.mr.rejectedOpen]).toEqual(['fulfilled', 0]);
    expect(await refusal(accept(open.id, [open.lines[1].id]))).toMatch(/is fulfilled: a rejection is accepted on an approved, open MR/);
  });
});

describe('projected stock at review', () => {
  test('each decision keeps its item\'s projected stock without this MR as it was then; the MR page shows it live', async () => {
    await stock(1000);
    const other = await raise({ jobDocId: await job(), lines: [paperLine(300)] });
    await submit(other.id);
    await review(other.id, [{ lineId: other.lines[0].id, decision: 'approve' }]);
    await raise({ mrType: 'advance', purposeCategory: 'bulk_discount', lines: [paperLine(500)] });
    const mr = await raise({ jobDocId: await job(), lines: [paperLine(400), { itemId: t.ink, quantity: 2 }] });
    await submit(mr.id);
    const decided = await review(mr.id, [{ lineId: mr.lines[0].id, decision: 'approve' }, { lineId: mr.lines[1].id, decision: 'hold' }]);
    // 1000 on hand + 500 the advance MR still buys − 300 the other job needs (this MR left out)
    const paperThen = { onHand: 1000, heldForMrs: 300, freeNow: 700, onOrder: 0, inRfq: 0, requested: 500, wanted: 300, waiting: 0, projected: 1200 };
    expect(decided.lines[0].atReview).toMatchObject({ projected: 1200, projection: paperThen });
    // The held line keeps the figures it was held on, projected too
    expect(decided.lines[1].atReview).toMatchObject({ projected: 0, projection: { onHand: 0, projected: 0 } });

    await stock(200);
    const page = await http().get(`/admin/material-requisitions/${mr.id}`).set('Authorization', `Bearer ${t.users.ravi.token}`);
    expect(page.body.data.lines[0].atReview).toMatchObject({ projected: 1200, projection: paperThen });
    expect(page.body.data.lines[0].projected).toMatchObject({ onHand: 1200, heldForMrs: 700, requested: 500, wanted: 300, projected: 1400 });
    expect(page.body.data.lines[0].projected.docs.wanted).toEqual([{ docId: other.id, number: other.number, qty: 300 }]);
  });
});
