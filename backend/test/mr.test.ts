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
import { MrInput, MrService, PURPOSE_REQUIRED } from '../src/modules/stock/mr.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { MaterialIssueService } from '../src/modules/stock/material-issue.service';
import { changeLog } from '../src/db/schema';
import { HOLD_DAYS, HOLD_ORDER, ReservationService } from '../src/modules/stock/reservation.service';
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
      ink: (await items.create(ctx, { itemType: 'ink', name: 'Process Cyan', stockSection: 'store' })).id,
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
/** An MR's hold history (HoldHistoryService), oldest first */
const holdLog = async (mrId: string) => (await owner.query(`select user_id, reason, meta from change_log where doc_id = $1 and kind = 'hold' order by seq`, [mrId])).rows
  .map((r) => ({ text: r.meta.text, reason: r.reason, by: r.user_id, cause: r.meta.hold.cause, held: r.meta.hold.held, short: r.meta.hold.short, own: r.meta.hold.own }));

describe('making and editing an MR', () => {
  test('a job MR: numbered, in the job\'s document flow, quantities in stock units; checks on what it asks', async () => {
    const jobId = await job();
    const mr = await raise({ jobDocId: jobId, lines: [paperLine(5, { uom: 'Ream' }), { itemId: t.ink, quantity: 2 }] });
    expect(mr).toMatchObject({ number: expect.stringMatching(/^MR-\d{4}-0001$/), status: 'draft', mrType: 'job' });
    expect(mr.lines.map((l) => [l.itemName, l.quantity, l.uom, l.entryQuantity, l.entryUom])).toEqual([['Art Card - 300 GSM - ITC', 2500, 'Sheets', 5, 'Ream'], ['Process Cyan', 2, 'Kg', 2, 'Kg']]);
    const flow = await inT((ctx) => app.get(DocumentService).flow(ctx, jobId));
    expect(flow.map((f) => [f.docType, f.relation])).toEqual([['MR', 'material_for']]);

    expect(await refusal(raise({ lines: [paperLine(10)] }))).toBe('A job MR is for a job: which one?');
    expect(await refusal(raise({ mrType: 'advance', lines: [paperLine(10)] }))).toBe('An advance purchase needs its purpose: why is it bought ahead? (price_increase, bulk_discount, safety_stock, long_lead_time, reorder_level, mrp, other)');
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
  test('approved job MR lines reserve, the line held first keeping its stock (owner 2026-11-17); pending, held, advance and draft lines reserve nothing; quarantine stock is not usable', async () => {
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
    // Approved first: A keeps its 600 though B, approved later, is needed sooner (a firm hold); B gets the rest
    await review(a.id, [{ lineId: a.lines[0].id, decision: 'approve' }]);
    expect((await figures(a.id))[0]).toMatchObject({ reserved: 600, free: 400 });
    await review(b.id, [{ lineId: b.lines[0].id, decision: 'approve' }]);
    await review(c.id, [{ lineId: c.lines[0].id, decision: 'approve' }]);
    await review(held.id, [{ lineId: held.lines[0].id, decision: 'hold' }]);
    expect((await figures(a.id))[0]).toMatchObject({ stillToIssue: 600, reserved: 600, short: 0 });
    expect((await figures(b.id))[0]).toMatchObject({ reserved: 400, free: 0, available: 400, short: 300 });
    expect((await figures(c.id))[0]).toMatchObject({ reserved: 0, short: 200 });
    expect((await figures(held.id))[0]).toMatchObject({ reserved: 0 });
    // An advance purchase buys its full quantity
    expect((await figures(adv.id))[0]).toMatchObject({ reserved: 0, available: 0, short: 500, toRfq: 500 });
    expect((await figures(draft.id))[0]).toMatchObject({ reserved: 0, free: 0, toRfq: 50 });
    // Each approved line holds from its approval
    const lines = (await owner.query('select mr_id, held_since, decided_at from mr_lines where mr_id = any($1) order by mr_id', [[a.id, b.id, held.id]])).rows;
    expect(lines.find((r) => r.mr_id === a.id).held_since).toEqual(lines.find((r) => r.mr_id === a.id).decided_at);
    expect(lines.find((r) => r.mr_id === held.id).held_since).toBeNull();

    // The setting by need date (the earlier order): B, needed sooner, first; then A; C (no date) after both
    await inT((ctx) => app.get(SettingsService).set(ctx, HOLD_ORDER, 'need_date', { plantId: t.ahd }));
    expect((await figures(b.id))[0]).toMatchObject({ stillToIssue: 700, reserved: 700, short: 0 });
    expect((await figures(a.id))[0]).toMatchObject({ reserved: 300, free: 0, available: 300, short: 300 });
    expect((await figures(c.id))[0]).toMatchObject({ reserved: 0, short: 200 });
  });

  test('first held keeps it: a more urgent job approved later waits; Move hold gives it the stock on purpose, with a reason, in the MR\'s history', async () => {
    await stock(500);
    const day = (n: number) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const slow = await raise({ jobDocId: await job(), requiredBy: day(20), lines: [paperLine(400)] });
    const urgent = await raise({ jobDocId: await job(), requiredBy: day(1), lines: [paperLine(300)] });
    for (const mr of [slow, urgent]) await submit(mr.id);
    await review(slow.id, [{ lineId: slow.lines[0].id, decision: 'approve' }]);
    await review(urgent.id, [{ lineId: urgent.lines[0].id, decision: 'approve' }]);
    expect([(await figures(slow.id))[0].reserved, (await figures(urgent.id))[0].reserved]).toEqual([400, 100]);
    const move = async (by: string, reason: unknown, lineId = urgent.lines[0].id, mrId = urgent.id) => inT(async (ctx) => mrs.moveHold(ctx, await who(by), mrId, lineId, reason), by);
    expect(await refusal(move('meena', 'rush'))).toBe('Say why this line should get the stock first (at least 5 characters)');
    expect(await refusal(move('ravi', 'client moved the date'))).toMatch(/materialRequisition_approve/);
    const pending = await raise({ jobDocId: await job(), lines: [paperLine(10)] });
    await submit(pending.id);
    expect(await refusal(move('meena', 'client moved the date', pending.lines[0].id, pending.id))).toBe(`Line 1 (Art Card - 300 GSM - ITC) of ${pending.number} is pending: only an approved line holds stock. Approve it first`);
    expect(await refusal(move('meena', 'client moved the date', slow.lines[0].id, slow.id))).toBe(`Line 1 (Art Card - 300 GSM - ITC) of ${slow.number} is already first for Art Card - 300 GSM - ITC: no other line comes before it`);
    const moved = await move('meena', 'client moved the date');
    expect(moved.lines[0].heldSince).toBeTruthy();
    expect([(await figures(slow.id))[0].reserved, (await figures(urgent.id))[0].reserved]).toEqual([200, 300]);
    // In the hold history (owner 2026-11-17): the line moved, with the reason and the lines it went ahead of; the line overtaken
    const [entry] = (await owner.query(`select reason, user_id, meta from change_log where doc_id = $1 and kind = 'hold' and meta->'hold'->>'cause' = 'moved'`, [urgent.id])).rows;
    expect([entry.meta.text, entry.reason, entry.user_id]).toEqual([`moved this line ahead of ${slow.number} for Art Card - 300 GSM - ITC: holds 300 Sheets; 0 short`, 'client moved the date', t.users.meena.id]);
    expect(entry.meta.hold.ahead).toEqual([{ lineId: slow.lines[0].id, mrId: slow.id, number: slow.number }]);
    expect(entry.meta.hold.heldSince.to < entry.meta.hold.heldSince.from).toBe(true);
    expect((await holdLog(slow.id)).at(-1)).toMatchObject({ text: `moved ${urgent.number} ahead of this line: 200 Sheets of Art Card - 300 GSM - ITC went to it; holds 200; 200 short`, reason: 'client moved the date', cause: 'overtaken' });
    // Over the API, as the approver
    const api = await http().post(`/admin/material-requisitions/${slow.id}/lines/${slow.lines[0].id}/move-hold`).set('Authorization', `Bearer ${t.users.meena.token}`).send({ reason: 'press slot moved up' });
    expect(api.status).toBe(201);
    expect([(await figures(slow.id))[0].reserved, (await figures(urgent.id))[0].reserved]).toEqual([400, 100]);
    // By need date the job's date decides: no hold is moved by hand
    await inT((ctx) => app.get(SettingsService).set(ctx, HOLD_ORDER, 'need_date', { plantId: t.ahd }));
    expect(await refusal(move('meena', 'client moved the date'))).toBe('Here the job needing the stock soonest gets it first (setting Hold order: need date), so a hold is not moved by hand: change the job\'s required-by date instead');
  });

  test('a hold with a last day (0369): none by default; past the plant\'s hold days the line keeps only its own goods, unless its job is released; Extend gives it a later day, behind the lines holding now; Release and Reserve again', async () => {
    await stock(500);
    const day = (n: number) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const [oldJob, newJob] = [await job(), await job()];
    const old = await raise({ jobDocId: oldJob, lines: [paperLine(400)] });
    const fresh = await raise({ jobDocId: newJob, lines: [paperLine(300)] });
    for (const mr of [old, fresh]) await submit(mr.id);
    await review(old.id, [{ lineId: old.lines[0].id, decision: 'approve' }]);
    await review(fresh.id, [{ lineId: fresh.lines[0].id, decision: 'approve' }]);
    const held = async () => [(await figures(old.id))[0].reserved, (await figures(fresh.id))[0].reserved];
    const list = async (tab?: 'reserved' | 'ending' | 'expired' | 'released' | 'done') => inT((ctx) => app.get(ReservationService).holdsList(ctx, { plantIds: [t.ahd], tab, limit: 50, offset: 0 }));
    const rowOf = async (mrId: string) => (await list()).rows.find((r) => r.mrId === mrId)!;
    // Held 30 days ago; with no hold days (the default) nothing ends
    await owner.query(`update mr_lines set held_since = now() - interval '30 days' where id = $1`, [old.lines[0].id]);
    expect(await held()).toEqual([400, 100]);
    expect((await rowOf(old.id))).toMatchObject({ status: 'reserved', ends: null, need: 400, consumed: 0, reserved: 400, short: 0, released: 0 });
    expect((await rowOf(fresh.id))).toMatchObject({ status: 'reserved', reserved: 100, short: 200 });
    // 7 days at the plant: the old line is past its last day, the stock goes to the next
    await inT((ctx) => app.get(SettingsService).set(ctx, HOLD_DAYS, 7, { plantId: t.ahd }));
    expect(await held()).toEqual([0, 300]);
    expect((await rowOf(old.id))).toMatchObject({ status: 'expired', ends: day(-23), reserved: 0, released: 400, daysLeft: -23 });
    expect((await list()).counts).toMatchObject({ expired: 1, reserved: 1 });
    expect((await list('expired')).rows.map((r) => r.mrNumber)).toEqual([old.number]);
    // A job released keeps its hold whatever the day
    await owner.query(`insert into meta.doc_type_statuses (doc_type, status) values ('TJOB', 'released') on conflict do nothing`);
    await owner.query(`update documents set status = 'released' where id = $1`, [oldJob]);
    expect(await held()).toEqual([400, 100]);
    await owner.query(`update documents set status = (select status from documents where id = $2) where id = $1`, [oldJob, newJob]);
    expect(await held()).toEqual([0, 300]);
    // Extend: with a reason, today or later; the line comes back behind the one holding now
    const extend = (until: unknown, reason: unknown) => inT((ctx) => mrs.extendHold(ctx, old.id, [old.lines[0].id], until, reason), 'meena');
    expect(await refusal(extend(day(5), ''))).toBe('Give the reason for keeping the stock longer (at least 3 characters)');
    expect(await refusal(extend(day(-1), 'client confirmed'))).toBe('The day the stock is kept until can\'t be before today');
    expect(await extend(day(5), 'client confirmed')).toBe(1);
    expect(await held()).toEqual([200, 300]);
    expect((await rowOf(old.id))).toMatchObject({ status: 'reserved', ends: day(5), endsTyped: true, reserved: 200, short: 200 });
    // Release: the line gives its stock up; Reserve again takes what is free
    await inT((ctx) => mrs.unreserveLines(ctx, old.id, [old.lines[0].id], 'job postponed'), 'meena');
    expect(await held()).toEqual([0, 300]);
    expect((await rowOf(old.id))).toMatchObject({ status: 'released', released: 400, releaseReason: 'job postponed' });
    await inT((ctx) => mrs.reserveLines(ctx, old.id, [old.lines[0].id]), 'meena');
    expect(await held()).toEqual([200, 300]);
  });

  test('held since: kept through a decision changed back and forth, cleared when held or rejected, and filled for old lines by the migration', async () => {
    const mr = await raise({ jobDocId: await job(), lines: [paperLine(100)] });
    await submit(mr.id);
    await review(mr.id, [{ lineId: mr.lines[0].id, decision: 'approve' }]);
    const since = async () => (await owner.query('select held_since from mr_lines where id = $1', [mr.lines[0].id])).rows[0].held_since;
    const first = await since();
    expect(first).toBeTruthy();
    // Changed to held: holds nothing; approved again later: a new place
    await inT(async (ctx) => mrs.changeDecisions(ctx, await who('meena'), mr.id, [{ lineId: mr.lines[0].id, decision: 'hold' }]), 'meena');
    expect(await since()).toBeNull();
    await review(mr.id, [{ lineId: mr.lines[0].id, decision: 'approve' }]);
    expect((await since()).getTime()).toBeGreaterThanOrEqual(first.getTime());
    // The migration's backfill: an approved line with none takes its decision time
    await owner.query('update mr_lines set held_since = null where id = $1', [mr.lines[0].id]);
    const sql = (await import('node:fs')).readFileSync(`${__dirname}/../drizzle/0147_firm_holds.sql`, 'utf8');
    const backfill = sql.split('--> statement-breakpoint').find((x) => x.includes('SET "held_since"')) as string;
    await owner.query(backfill);
    const row = (await owner.query('select held_since, decided_at from mr_lines where id = $1', [mr.lines[0].id])).rows[0];
    expect(row.held_since).toEqual(row.decided_at);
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
    expect(await refusal(sendFor(covered.id))).toBe(`Nothing to buy on ${covered.number}: stock or a purchase coming covers the approved lines`);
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
    // A draft is cancelled without a reason, as in the current app
    expect((await inT((ctx) => mrs.cancel(ctx, draft.id, ''))).status).toBe('cancelled');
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
    expect(await refusal(advance({ purposeCategory: 'cheap' }))).toBe('The purpose category is one of: price_increase, bulk_discount, safety_stock, long_lead_time, reorder_level, mrp, other');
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

describe('hold history (owner 2026-11-17)', () => {
  const PAPER = 'Art Card - 300 GSM - ITC';

  test('approved, issued, back from the floor, closed and re-opened: each change to what a line holds, with who, why and the figures after; nothing for a line that holds nothing', async () => {
    await stock(1000);
    const a = await raise({ jobDocId: await job(), lines: [paperLine(600), { itemId: t.ink, quantity: 5 }] });
    const b = await raise({ jobDocId: await job(), lines: [paperLine(700)] });
    for (const mr of [a, b]) await submit(mr.id);
    // Approved: what each line holds; the rejected line holds nothing (no entry)
    await review(a.id, [{ lineId: a.lines[0].id, decision: 'approve' }, { lineId: a.lines[1].id, decision: 'reject', reason: 'not needed' }]);
    expect(await holdLog(a.id)).toEqual([{ text: `held 600 Sheets of ${PAPER}; 0 short`, reason: null, by: t.users.meena.id, cause: 'approved', held: 600, short: 0, own: 0 }]);
    await review(b.id, [{ lineId: b.lines[0].id, decision: 'approve' }]);
    expect(await holdLog(b.id)).toEqual([{ text: `held 400 Sheets of ${PAPER}; 300 short`, reason: null, by: t.users.meena.id, cause: 'approved', held: 400, short: 300, own: 0 }]);

    // Issued on its slip: holds what it still needs; B is not touched (nothing of what it holds changed)
    const slips = app.get(MaterialIssueService);
    const slip = await inT(async (ctx) => slips.create(ctx, { mrId: a.id, issuedTo: t.users.ravi.id, lines: [{ mrLineId: a.lines[0].id, quantity: 250 }] }, await who('ravi')), 'ravi');
    const issued = await inT(async (ctx) => slips.issue(ctx, slip.id, await who('ravi')), 'ravi');
    expect((await holdLog(a.id)).at(-1)).toEqual({ text: `issued 250 Sheets of ${PAPER} on ${issued.number}: holds 350; 0 short`, reason: null, by: t.users.ravi.id, cause: 'issued', held: 350, short: 0, own: 0 });
    expect(await holdLog(b.id)).toHaveLength(1);
    // Back from the floor: it holds them again
    await inT(async (ctx) => slips.recordReturn(ctx, slip.id, { lines: [{ lineId: issued.lines[0].id, quantity: 50, returnTo: 'stock', reason: 'job ran short of plates' }] }, await who('ravi')), 'ravi');
    expect((await holdLog(a.id)).at(-1)).toMatchObject({ text: `took back 50 Sheets of ${PAPER} from the floor: holds 400; 0 short`, cause: 'issued', held: 400 });
    expect(await holdLog(b.id)).toHaveLength(1);

    // Closed by hand: freed with its reason; B, short, gets it (the first cause, the close)
    await inT((ctx) => mrs.close(ctx, a.id, 'job ran with fewer sheets'), 'meena');
    expect((await holdLog(a.id)).at(-1)).toEqual({ text: `freed when ${a.number} was closed: 400 Sheets of ${PAPER} back to free stock`, reason: 'job ran with fewer sheets', by: t.users.meena.id, cause: 'freed', held: 0, short: 0, own: 0 });
    expect((await holdLog(b.id)).at(-1)).toMatchObject({ text: `closed ${a.number}: 300 Sheets of ${PAPER} came to this line; holds 700; 0 short`, reason: 'job ran with fewer sheets', cause: 'freed', held: 700, short: 0 });
    // Re-opened: held first, it takes its place back (firm holds); B loses what it got
    await inT((ctx) => mrs.reopen(ctx, a.id, 'the job needs the sheets after all'), 'meena');
    expect((await holdLog(a.id)).at(-1)).toMatchObject({ text: `held again when ${a.number} was re-opened: 400 Sheets of ${PAPER}; 0 short`, cause: 'restored', held: 400 });
    expect((await holdLog(b.id)).at(-1)).toMatchObject({ text: `re-opened ${a.number}: 300 Sheets of ${PAPER} went from this line; holds 400; 300 short`, cause: 'restored', held: 400, short: 300 });
  });

  test('written in the transaction of the event: an action refused writes nothing; another company sees none of it', async () => {
    await stock(500);
    const a = await raise({ jobDocId: await job(), lines: [paperLine(400)] });
    const b = await raise({ jobDocId: await job(), lines: [paperLine(300)] });
    for (const mr of [a, b]) await submit(mr.id);
    await review(a.id, [{ lineId: a.lines[0].id, decision: 'approve' }]);
    await review(b.id, [{ lineId: b.lines[0].id, decision: 'approve' }]);
    const count = async () => Number((await owner.query(`select count(*) as n from change_log where kind = 'hold'`)).rows[0].n);
    expect(await count()).toBe(2);
    // Refused (B holds 100, there is nothing free): the hold history is rolled back with it
    expect(await refusal(inT(async (ctx) => mrs.issue(ctx, { mrId: b.id, lineId: b.lines[0].id, storageLocationId: t.store, quantity: 150 }, await who('ravi')), 'ravi'))).toMatch(/^Only 100 Sheets/);
    // A review refused after its decisions were written: none of its entries stay
    const c = await raise({ jobDocId: await job(), lines: [paperLine(10)] });
    await submit(c.id);
    expect(await refusal(review(c.id, [{ lineId: c.lines[0].id, decision: 'approve' }], 'ravi'))).toBeTruthy();
    expect(await count()).toBe(2);
    // Row-level security: another company reads none of them
    const [{ id: other }] = (await owner.query(`insert into tenants (code, name) values ('beta', 'Beta') returning id`)).rows;
    expect(await db.inContext({ tenantId: other }, (ctx) => ctx.tx.select().from(changeLog))).toEqual([]);
    expect(await inT((ctx) => ctx.tx.select().from(changeLog))).not.toHaveLength(0);
  });
});
