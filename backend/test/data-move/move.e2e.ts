import path from 'node:path';
import { MongoClient, ObjectId } from 'mongodb';
import { Client } from 'pg';
import { NestFactory } from '@nestjs/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../../src/app.module';
import { loadEnv } from '../../src/config/env';
import { DbService } from '../../src/db/db.service';
import { StockLedgerService } from '../../src/modules/stock/stock-ledger.service';
import { compatId, MoveStopped } from '../../src/data-move/core';
import { reconcile } from '../../src/data-move/reconcile';
import { runMove } from '../../src/data-move/run';
import { TEST_CONFIG } from './config';
import { createTestDatabase } from './pg';

/**
 * The data move end to end, on data the current app made itself: the current app (backend/, on an in-memory MongoDB)
 * runs every parity scenario and the data move's own; each scenario's database is moved into a throwaway local
 * PostgreSQL (dry run, apply, apply again), and the reconciliation must find no difference. Then the refusals.
 * Never a real database: the in-memory MongoDB and a local *_test PostgreSQL only.
 */
const OLD_PORT = Number(process.env.DATA_MOVE_OLD_PORT || 4790);
/** Snapshots that stop on purpose: the current app's own data defects, named by the rule that stops them */
const EXPECTED_STOPS: Record<string, string[]> = {
  'orderFlow/07-update-quantity-batches': ['orderflow.figures'],
  'orderFlow/09-revoke-two-cards': ['jobcards.one_open'],
};

let old: { mongo: { uri: string }; stop: () => Promise<void> };
let runs: { id: string; snapshot: string; error: string | null; failedChecks: string[] }[] = [];
let pg: Awaited<ReturnType<typeof createTestDatabase>>;
const opts = (db: string, apply: boolean, confirm = db) => ({ mongoUri: old.mongo.uri, mongoDb: db, confirmSource: confirm, apply, databaseUrl: pg.databaseUrl, config: { ...TEST_CONFIG, goLive: new Date() } });

const count = async (sql: string) => {
  const c = new Client({ connectionString: pg.ownerUrl });
  await c.connect();
  try { return Number((await c.query(sql)).rows[0].n); } finally { await c.end(); }
};

/** A copy of a snapshot with one change, for the refusals */
const variant = async (from: string, to: string, change: (db: ReturnType<MongoClient['db']>) => Promise<void>) => {
  const client = await MongoClient.connect(old.mongo.uri);
  try {
    const src = client.db(from); const dst = client.db(to);
    await dst.dropDatabase();
    for (const { name } of await src.listCollections({}, { nameOnly: true }).toArray()) {
      const rows = await src.collection(name).find({}).toArray();
      if (rows.length) await dst.collection(name).insertMany(rows);
    }
    await change(dst);
  } finally { await client.close(); }
};

beforeAll(async () => {
  const kit = await import(path.join(__dirname, 'old-app', 'scenarios.mjs'));
  old = await kit.startOldApp({ port: OLD_PORT });
  if (!/^mongodb:\/\/127\.0\.0\.1:/.test(old.mongo.uri)) throw new Error('The tests read the in-memory MongoDB only');
  runs = await kit.runScenarios(old);
  pg = await createTestDatabase('dmtest');
});

afterAll(async () => {
  await old?.stop();
  await pg?.drop();
});

describe('data move: every scenario of the current app, moved and reconciled', () => {
  it('the current app ran every scenario', () => {
    expect(runs.length).toBeGreaterThanOrEqual(20);
    expect(runs.filter((r) => r.error || r.failedChecks.length)).toEqual([]);
  });

  it('each scenario: dry run (nothing stays), apply, reconcile, apply again (nothing new), reconcile again', async () => {
    const results: Record<string, string> = {};
    for (const run of runs) {
      await pg.truncate();
      const stops = EXPECTED_STOPS[run.id];
      if (stops) {
        const e = await runMove(opts(run.snapshot, false)).catch((x) => x);
        expect(e, run.id).toBeInstanceOf(MoveStopped);
        expect((e as MoveStopped).stops.map((s) => s.rule).sort(), run.id).toEqual(stops);
        results[run.id] = `stops: ${stops.join(', ')}`;
        continue;
      }
      await runMove(opts(run.snapshot, false));
      expect(await count('select count(*) as n from documents'), `${run.id}: the dry run leaves nothing`).toBe(0);
      const first = await runMove(opts(run.snapshot, true));
      const rec = await reconcile({ ...opts(run.snapshot, true), onlyChecks: undefined });
      expect(rec.differences, run.id).toEqual([]);
      const second = await runMove(opts(run.snapshot, true));
      const added = second.written.flatMap((w) => Object.entries(w.tables).filter(([, t]) => t.inserted > 0).map(([n, t]) => `${w.type}.${n}: ${t.inserted}`));
      expect(added, `${run.id}: a second run writes nothing`).toEqual([]);
      expect((await reconcile(opts(run.snapshot, true))).differences, run.id).toEqual([]);
      results[run.id] = `moved: ${first.plans.reduce((t, p) => t + p.read, 0)} records read`;
    }
    expect(Object.keys(results).length).toBe(runs.length);
  });

  it("a moved document's id on the screens (the compatibility layer's _id) is its old MongoDB _id", async () => {
    const run = runs.find((r) => r.id === 'inventory/08-purchase-return')!;
    await pg.truncate();
    await runMove(opts(run.snapshot, true));
    const client = await MongoClient.connect(old.mongo.uri);
    try {
      const mr = await client.db(run.snapshot).collection('materialrequisitions').findOne({});
      const c = new Client({ connectionString: pg.ownerUrl });
      await c.connect();
      try {
        const rows = (await c.query(`select id from documents where doc_type = 'MR' and number = $1`, [mr!.requisitionNo])).rows;
        expect(rows.length).toBe(1);
        expect(compatId(rows[0].id)).toBe(String(mr!._id));
        const line = (await c.query(`select id from mr_lines where mr_id = $1 order by line_no limit 1`, [rows[0].id])).rows[0];
        expect(compatId(line.id)).toBe(String(mr!.items[0]._id));
      } finally { await c.end(); }
    } finally { await client.close(); }
  });
});

describe('machines become work centres (owner 2026-11-02)', () => {
  it('in the plant of the move, their figures as numbers (else kept as typed and listed); Job Sheets and Job Cards linked to the machine their name is', async () => {
    const n = async (sql: string) => count(`select count(*) as n from (${sql}) x`);
    const masters = runs.find((r) => r.id === 'dataMove/order-masters')!;
    expect(masters, 'the scenario ran').toBeTruthy();
    await pg.truncate();
    const moved = await runMove(opts(masters.snapshot, true));
    expect(await n(`select 1 from machines m join plants p on p.id = m.plant_id`)).toBe(2);
    expect(await n(`select 1 from machines where code = 'MCH-PRINT-1' and speed_per_hour = 12000 and speed_unit = 'sheets'`)).toBe(1);
    expect(await n(`select 1 from machines where code = 'MCH-CUT-1' and speed_per_hour is null and extra_details->>'speed' = 'about 40 cuts/min'
      and make_ready_minutes = 20 and max_sheet_length_in = 45 and max_sheet_width_in = 45 and min_sheet_length_in = 10 and min_sheet_width_in = 8`)).toBe(1);
    // Their operations guessed from their type, for the production head to check (M0b)
    expect(await n(`select 1 from machines where code = 'MCH-PRINT-1' and operation_kinds = '{printing}'`)).toBe(1);
    expect(await n(`select 1 from machines where code = 'MCH-CUT-1' and operation_kinds = '{sheeting,guillotine}'`)).toBe(1);
    // A department no Department of the current app is called: no link, its name kept in the details (SCHEMA-09)
    expect(await n(`select 1 from machines where code = 'MCH-PRINT-1' and department_id is null and extra_details->>'department' = 'Printing'`)).toBe(1);
    const summary = moved.plans.flatMap((p) => p.summary);
    expect(summary.some((l) => l.startsWith('Machines\' operations are guessed from their type'))).toBe(true);
    expect(summary.some((l) => l.startsWith('Machines with a figure that is not a number'))).toBe(true);
    expect(summary.some((l) => l.includes('Polar 115') && l.includes('speed "about 40 cuts/min"'))).toBe(true);

    const steps = runs.find((r) => r.id === 'dataMove/process-dispatch')!;
    await pg.truncate();
    const flow = await runMove(opts(steps.snapshot, true));
    // By its code (case aside): linked, the name as typed kept; a press no machine is: kept as typed, unlinked, listed
    expect(await n(`select 1 from job_sheets s join machines m on m.id = s.machine_id where m.code = 'KOMORI-1' and s.machine_name = 'komori-1'`)).toBe(1);
    expect(await n(`select 1 from job_sheets where machine_id is null and machine_name = 'Roland 700'`)).toBe(1);
    expect(await n(`select 1 from job_cards c join machines m on m.id = c.machine_id where m.code = 'KOMORI-1'`)).toBe(1);
    expect(await n(`select 1 from job_cards where machine_id is null and machine_name = 'Roland 700'`)).toBe(1);
    const lines = flow.plans.flatMap((p) => p.summary);
    expect(lines.some((l) => l.startsWith('Job Sheets whose machine name is no machine') && l.endsWith(': 1'))).toBe(true);
    expect(lines.some((l) => l.includes('"Roland 700" is no machine of the Machine master'))).toBe(true);
  });
});

describe('reorder levels: the one place for an item\'s minimum (owner 2026-11-02)', () => {
  it('every reorder level moved (a removed one kept as removed, one by name on the item made for it); a master\'s minimum with no level becomes one', async () => {
    const masters = runs.find((r) => r.id === 'dataMove/order-masters')!;
    await pg.truncate();
    const moved = await runMove(opts(masters.snapshot, true));
    const c = new Client({ connectionString: pg.ownerUrl });
    await c.connect();
    try {
      const rows = (await c.query(`select i.name, i.item_type, r.reorder_level::float8 as l, r.reorder_qty::float8 as q, r.lead_time_days as d, r.status
        from material_planning_policies r join items i on i.id = r.item_id order by i.name`)).rows.map((r) => [r.name, r.item_type, r.l, r.q, r.d, r.status]);
      expect(rows).toEqual([
        ['Art Card - 300 GSM - ITC', 'paper', 1500, 4000, 5, 'active'],
        ['Carton glue', 'other', 5, 10, 7, 'deleted'],
        ['Duplex Board - 350 GSM - ITC', 'paper', 800, 800, 7, 'active'],
        ['Packing tape', 'packing', 20, 100, 2, 'active'],
      ]);
      // Each with its company and its change history
      expect(Number((await c.query(`select count(*) n from material_planning_policies r join companies co on co.id = r.company_id`)).rows[0].n)).toBe(4);
      // Every ink is Floor Inventory, every other item Store Inventory
      const marks = (await c.query(`select item_type, stock_section, count(*)::int n from items group by 1, 2 order by 1, 2`)).rows;
      expect(marks.filter((m) => (m.item_type === 'ink') !== (m.stock_section === 'floor'))).toEqual([]);
      expect(marks.some((m) => m.item_type === 'ink')).toBe(true);
    } finally { await c.end(); }
    expect(moved.plans.flatMap((p) => p.summary).some((l) => l.includes('3 reorder levels moved; 1 made from an item\'s minimum stock level'))).toBe(true);
  });
});

describe('data move round 2: the platform\'s newer documents, carried', () => {
  it('the receiving-stock scenario made each of them in the current app, and each moved', async () => {
    const run = runs.find((r) => r.id === 'dataMove/receiving-stock')!;
    expect(run, 'the scenario ran').toBeTruthy();
    await pg.truncate();
    await runMove(opts(run.snapshot, true));
    const n = async (sql: string) => count(`select count(*) as n from (${sql}) x`);
    expect(await n(`select 1 from documents where doc_type = 'GATE'`)).toBe(2);
    expect(await n(`select 1 from gate_entries where grn_id is not null`)).toBe(1);
    expect(await n(`select 1 from documents where doc_type = 'GATE' and status = 'returned'`)).toBe(1);
    expect(await n(`select 1 from documents where doc_type = 'GRN' and status = 'qc_passed'`)).toBe(1);
    expect(await n(`select 1 from grns g join documents d on d.id = g.receipt_doc_id where g.gate_entry_id is not null`)).toBe(1);
    expect(await n(`select 1 from stock_balances where stock_type = 'quality' and quantity > 0`)).toBe(1);
    expect(await n(`select 1 from po_versions`)).toBe(2);
    expect(await n(`select 1 from documents where doc_type = 'DN' and status = 'disputed'`)).toBe(1);
    expect(await n(`select 1 from documents where doc_type = 'TRF'`)).toBe(2);
    expect(await n(`select 1 from material_issue_returns`)).toBe(1);
    expect(await n(`select 1 from material_requisitions where deleted_at is not null`)).toBe(1);
    expect(await n(`select 1 from document_links where relation = 'amended_as'`)).toBe(1);
    expect(await n(`select 1 from mr_lines where decision = 'pending' and sent_for_rfq_at is null and mr_id in (select mr_id from mr_lines group by mr_id having count(*) = 5)`)).toBeGreaterThanOrEqual(1);
    expect(await n(`select 1 from job_sheet_pending_closures where pending_qty = 2000`)).toBe(1);
    expect(await n(`select 1 from approval_rules where doc_type = 'ADJ'`)).toBe(2);
    expect(await n(`select 1 from settings where key in ('receiving.over_receipt_percent', 'receiving.batch_required')`)).toBe(2);
  });

  it("the platform never reverses the opening stock or a posting moved without lines", async () => {
    const app = await NestFactory.createApplicationContext(AppModule.forRoot(loadEnv({ NODE_ENV: 'test', DATABASE_URL: pg.databaseUrl, JWT_SECRET: 'x'.repeat(40), OUTBOX_POLL: 'false' })), { logger: false });
    try {
      const db = app.get(DbService); const ledger = app.get(StockLedgerService);
      const c = new Client({ connectionString: pg.ownerUrl });
      await c.connect();
      const [t] = (await c.query(`select id from tenants where code = 'parth'`)).rows;
      const opening = (await c.query(`select id from material_documents where idempotency_key = 'data-move:opening'`)).rows[0];
      const history = (await c.query(`select m.id from material_documents m where not exists (select 1 from stock_movements s where s.material_doc_id = m.id) limit 1`)).rows[0];
      await c.end();
      for (const [id, words] of [[opening.id, /opening stock of the move/], [history.id, /no stock lines to reverse/]] as const) {
        await expect(db.inContext({ tenantId: t.id }, (ctx) => ledger.reverse(ctx, id, 'a test reversal'))).rejects.toThrow(words);
      }
    } finally { await app.close(); }
  });
});

describe('data move: old Job Cards the factory finished (rule jobcards.finished_at_move, owner 2026-11-05)', () => {
  const NUMBER = '260101-A';
  const statusOf = async () => {
    const c = new Client({ connectionString: pg.ownerUrl });
    await c.connect();
    try {
      const [d] = (await c.query(`select d.status, (select string_agg(l.reason, ' | ') from change_log l where l.doc_id = d.id) as reason from documents d where d.doc_type = 'JC' and d.number = $1`, [NUMBER])).rows;
      return d;
    } finally { await c.end(); }
  };

  it('an old open card with no MR moves as complete, with its reason, reconciled; one the owner keeps stays open; a number no card has stops', async () => {
    // The first scenario with an open card and no MR for it, its job dated long before go-live
    const client = await MongoClient.connect(old.mongo.uri);
    let from = ''; let sheetId: unknown = null;
    try {
      for (const run of runs.filter((r) => !EXPECTED_STOPS[r.id])) {
        const db = client.db(run.snapshot);
        const withMr = new Set((await db.collection('materialrequisitions').find({}).toArray()).map((r) => String(r.jobCard)));
        const card = (await db.collection('jobcardgenerates').find({ status: 1, jobCardStatus: { $ne: 'complete' } }).toArray()).find((c) => !withMr.has(String(c._id)));
        if (card) { from = run.snapshot; sheetId = card.jobCardNo; break; }
      }
    } finally { await client.close(); }
    expect(from).not.toBe('');
    await variant(from, 'dm_old_job', async (db) => {
      await db.collection('jobsheetpreparations').updateOne({ _id: sheetId as never }, { $set: { jobCardNo: NUMBER } });
    });

    await pg.truncate();
    await runMove(opts('dm_old_job', true));
    const closed = await statusOf();
    expect(closed.status).toBe('complete');
    expect(closed.reason).toMatch(/status there: status 1, jobCardStatus \w+\); closed at the move: its job date is \d+ days before go-live/);
    expect((await reconcile(opts('dm_old_job', true))).differences).toEqual([]);

    const kept = { ...opts('dm_old_job', true), config: { ...opts('dm_old_job', true).config, keepJobsOpen: [NUMBER] } };
    await pg.truncate();
    await runMove(kept);
    expect((await statusOf()).status).toBe('open');
    expect((await reconcile(kept)).differences).toEqual([]);

    await pg.truncate();
    const e = await runMove({ ...kept, config: { ...kept.config, keepJobsOpen: ['260101-Z'] } }).catch((x) => x);
    expect(e).toBeInstanceOf(MoveStopped);
    expect((e as MoveStopped).stops).toEqual([expect.objectContaining({ rule: 'jobcards.keep_open', what: expect.stringContaining('260101-Z') })]);
  });
});

describe('data move: job workers among the vendors (rule suppliers.job_workers, owner 2026-11-05)', () => {
  it('a vendor whose name says its step gets the role, its line on the schedule and its stock place; a "(Jobwork)" vendor only the role; reconciled, and a second run adds nothing', async () => {
    const masters = runs.find((r) => r.id === 'dataMove/order-masters')!;
    await variant(masters.snapshot, 'dm_job_workers', async (db) => {
      await db.collection('vendors').updateOne({ vendorCode: 'PARV0201' }, { $set: { vendorName: 'Max Foil Print' } });
      const [v] = await db.collection('vendors').find({ vendorCode: 'PARV0201' }).toArray();
      await db.collection('vendors').insertOne({ ...v, _id: new ObjectId(), vendorCode: 'PARV0202', vendorName: 'Shreeji Corporation (Jobwork)', gstNo: '', email: 'patelaryan2707+box@gmail.com' });
    });
    await pg.truncate();
    await runMove(opts('dm_job_workers', true));
    const c = new Client({ connectionString: pg.ownerUrl });
    await c.connect();
    try {
      const roles = (await c.query(`select name, roles from suppliers where 'job_work' = any(roles) order by name`)).rows;
      expect(roles).toEqual([{ name: 'Max Foil Print', roles: ['tooling', 'job_work'] }, { name: 'Shreeji Corporation (Jobwork)', roles: ['tooling', 'job_work'] }]);
      expect((await c.query(`select m.name, m.code, (select t.name from machine_types t where t.id = m.machine_type_id) as machine_type, m.outside, m.operation_kinds, s.name as worker from machines m join suppliers s on s.id = m.supplier_id`)).rows)
        .toEqual([{ name: 'Max Foil Print', code: 'JW-PARV0201', machine_type: 'Job Worker', outside: true, operation_kinds: ['foil'], worker: 'Max Foil Print' }]);
      expect((await c.query(`select l.name, l.code from storage_locations l where l.kind = 'vendor'`)).rows).toEqual([{ name: 'Max Foil Print (job work)', code: 'JW-PARV0201' }]);
    } finally { await c.end(); }
    expect((await reconcile(opts('dm_job_workers', true))).differences).toEqual([]);
    const again = await runMove(opts('dm_job_workers', true));
    expect(again.written.flatMap((w) => Object.entries(w.tables).filter(([, t]) => t.inserted > 0).map(([n]) => n))).toEqual([]);
  });
});

describe('data move: refusals', () => {
  it('refuses unless --mongo-db is the same as --confirm-source, and reads nothing', async () => {
    await expect(runMove(opts('dm_08_inventory_08_purchase_return', true, 'dm_08_inventory_08_purchase_retur'))).rejects.toThrow(/must be the same as --confirm-source/);
  });

  it('a status no rule maps stops the move, naming the document, and nothing is written', async () => {
    await pg.truncate();
    await variant('dm_08_inventory_08_purchase_return', 'dm_refuse_status', async (db) => {
      await db.collection('materialrequisitions').updateOne({ requisitionNo: 'MR-2026-0001' }, { $set: { mrStatus: 'on_ice' } });
    });
    const e = await runMove(opts('dm_refuse_status', true)).catch((x) => x);
    expect(e).toBeInstanceOf(MoveStopped);
    expect((e as MoveStopped).stops).toEqual([expect.objectContaining({ rule: 'mr.status', what: expect.stringMatching(/^MR MR-2026-0001 .*status "on_ice" has no platform status/) })]);
    expect(await count('select count(*) as n from tenants')).toBe(0);
  });

  it('an MR department the current app does not have stops the move, naming the MR', async () => {
    await pg.truncate();
    await variant('dm_08_inventory_08_purchase_return', 'dm_refuse_department', async (db) => {
      await db.collection('materialrequisitions').updateOne({ requisitionNo: 'MR-2026-0001' }, { $set: { requestingDepartment: 'Accounts' } });
    });
    const e = await runMove(opts('dm_refuse_department', false)).catch((x) => x);
    expect(e).toBeInstanceOf(MoveStopped);
    expect((e as MoveStopped).stops).toEqual([expect.objectContaining({ rule: 'mr.department', what: expect.stringContaining('MR MR-2026-0001') })]);
    expect((e as MoveStopped).stops[0].what).toContain('"Accounts"');
  });

  it('a target tenant that holds records the move did not write is refused', async () => {
    await pg.truncate();
    await runMove(opts('dm_08_inventory_08_purchase_return', true));
    const c = new Client({ connectionString: pg.ownerUrl });
    await c.connect();
    try {
      const t = (await c.query(`select id from tenants where code = 'parth'`)).rows[0].id;
      await c.query(`insert into departments (tenant_id, name) values ($1, 'Made on the platform')`, [t]);
    } finally { await c.end(); }
    const e = await runMove(opts('dm_08_inventory_08_purchase_return', true)).catch((x) => x);
    expect(e).toBeInstanceOf(MoveStopped);
    expect((e as MoveStopped).stops.map((s) => s.rule)).toEqual(['move.fresh_tenant']);
  });
});
