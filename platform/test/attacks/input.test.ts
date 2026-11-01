/**
 * Bad input on an MR over HTTP (the current app's break/mr/badInput and limits, on the platform's own routes):
 *   I1 quantity 0, negative, text, too small to be a unit, absurdly large: refused at the door, nothing stored
 *   I2 no lines, lines not a list, a garbage or impossible required-by date: refused, never a 5xx
 *   I3 HTML / script in the remarks and the purpose is kept as text and returned unchanged
 *   I4 fields the server owns (status, number, approved / issued figures) sent by the client are ignored, on create and edit
 *   I5 the review: an approved quantity above the asked, 0, negative or text; an unknown decision; a line of ANOTHER MR:
 *      refused, and neither MR changes
 *   I6 a body field that should be a list sent as a string or an object, and database operators in the query: a 4xx
 *      or an empty answer, never a 5xx, never more rows
 */
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { DocumentService } from '../../src/core/documents/documents.service';
import { MrService } from '../../src/modules/inventory/mr.service';
import { buyingSetup, inDays, registerTestJob } from '../fixtures/purchasing';
import { startApp } from '../helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => { s = await buyingSetup(app, owner, http); });

const MR = '/admin/material-requisitions';
const as = (name: string) => ({ Authorization: `Bearer ${s.t.users[name].token}` });
const job = () => s.inT(async (ctx) => { const id = randomUUID(); await app.get(DocumentService).register(ctx, { id, docType: 'TJOB', companyId: s.t.companyId, plantId: s.t.ahd }); return id; });
const body = async (more: Record<string, unknown> = {}) => ({ mrType: 'job', plantId: s.t.ahd, jobDocId: await job(), lines: [{ itemId: s.t.paper, quantity: 100 }], ...more });
const create = async (more: Record<string, unknown> = {}) => http().post(MR).set(as('ravi')).send(await body(more));
const mrCount = async () => Number((await owner.query(`select count(*)::int as n from material_requisitions where tenant_id = $1`, [s.t.tenantId])).rows[0].n);
const isRefusal = (res: { status: number }) => res.status >= 400 && res.status < 500;

describe('bad input on an MR', () => {
  test('I1 a quantity of 0, negative, text, below any unit, or absurdly large is refused; nothing stored', async () => {
    const before = await mrCount();
    for (const quantity of [0, -5, 'ten', '', null, 1e-7, 1e12, 'Infinity', '1e400']) {
      const res = await create({ lines: [{ itemId: s.t.paper, quantity }] });
      expect(isRefusal(res), `${quantity}: ${res.status} ${JSON.stringify(res.body).slice(0, 120)}`).toBe(true);
    }
    expect(await mrCount()).toBe(before);
  });

  test('I2 no lines, lines not a list, an unknown item, a garbage or impossible date: refused, never a 5xx', async () => {
    const before = await mrCount();
    const cases: Record<string, unknown>[] = [
      { lines: [] }, { lines: undefined }, { lines: 'paper' }, { lines: { itemId: s.t.paper, quantity: 1 } }, { lines: [{ itemId: randomUUID(), quantity: 1 }] },
      { lines: [{ itemId: 'not-an-id', quantity: 1 }] }, { requiredBy: 'tomorrow-ish' }, { requiredBy: '2026-02-31' }, { requiredBy: '99999-01-01' }, { mrType: 'urgent' },
    ];
    for (const c of cases) {
      const res = await create(c);
      expect(isRefusal(res), `${JSON.stringify(c).slice(0, 80)}: ${res.status} ${JSON.stringify(res.body).slice(0, 120)}`).toBe(true);
    }
    expect(await mrCount()).toBe(before);
  });

  test('I3 HTML and script in the remarks are kept as text and come back unchanged', async () => {
    const remarks = '<script>alert(1)</script><img src=x onerror=alert(2)> & "quotes" \'single\'';
    const res = await create({ remarks, requiredBy: inDays(5) });
    expect(res.status).toBe(201);
    const back = await http().get(`${MR}/${res.body.data.id}`).set(as('ravi'));
    expect(back.body.data.remarks).toBe(remarks);
  });

  test('I4 fields the server owns are ignored on create and on edit', async () => {
    const res = await create({ status: 'approved', number: 'MR-HACK-1', approvedAt: '2020-01-01', approvedBy: s.t.users.meena.id,
      lines: [{ itemId: s.t.paper, quantity: 100, decision: 'approved', approvedQty: 99999, issuedQty: 50, poQty: 70 }] });
    expect(res.status).toBe(201);
    const mr = res.body.data;
    expect(mr.status).toBe('draft');
    expect(mr.number).not.toBe('MR-HACK-1');
    expect(mr.lines[0]).toMatchObject({ quantity: 100 });
    expect(mr.lines[0].issuedQty ?? 0).toBe(0);
    const edited = await http().patch(`${MR}/${mr.id}`).set(as('ravi')).send({ status: 'fulfilled', number: 'MR-HACK-2', remarks: 'edited' });
    expect(edited.status).toBeLessThan(500);
    const back = (await http().get(`${MR}/${mr.id}`).set(as('ravi'))).body.data;
    expect([back.status, back.number]).toEqual(['draft', mr.number]);
  });

  test('I5 the review: impossible quantities, an unknown decision, another MR\'s line: refused, and neither MR changes', async () => {
    const mine = (await create()).body.data;
    const other = (await create({ lines: [{ itemId: s.t.ink, quantity: 3 }] })).body.data;
    for (const m of [mine, other]) expect((await http().post(`${MR}/${m.id}/submit`).set(as('ravi'))).status).toBeLessThan(300);
    const review = (decisions: unknown) => http().post(`${MR}/${mine.id}/review`).set(as('meena')).send({ decisions, comment: 'checked' });
    const line = mine.lines[0].id;
    const attacks: unknown[] = [
      [{ lineId: line, decision: 'approve', quantity: 101 }], [{ lineId: line, decision: 'approve', quantity: -1 }], [{ lineId: line, decision: 'approve', quantity: 'lots' }],
      [{ lineId: line, decision: 'approve-all' }], [{ lineId: other.lines[0].id, decision: 'approve' }], [{ lineId: { $ne: null }, decision: 'approve' }], 'approve', { lineId: line, decision: 'approve' },
    ];
    for (const a of attacks) {
      const res = await review(a);
      expect(isRefusal(res), `${JSON.stringify(a).slice(0, 80)}: ${res.status} ${JSON.stringify(res.body).slice(0, 120)}`).toBe(true);
    }
    const mrs = app.get(MrService);
    const [a, b] = await Promise.all([mine.id, other.id].map((id) => s.inT((ctx) => mrs.get(ctx, id))));
    expect([a.status, b.status]).toEqual(['pending_approval', 'pending_approval']);
    expect([...a.lines, ...b.lines].map((l: { decision: string }) => l.decision)).toEqual(['pending', 'pending']);
  });

  test('I6 a list sent as a string or an object, and database operators in the query: never a 5xx, never more rows', async () => {
    const mine = (await create()).body.data;
    await http().post(`${MR}/${mine.id}/submit`).set(as('ravi'));
    for (const lineIds of ['all', { $gt: '' }, [{ $ne: null }]]) {
      const res = await http().post(`${MR}/${mine.id}/send-for-rfq`).set(as('meena')).send({ lineIds });
      expect(res.status, JSON.stringify(lineIds)).toBeLessThan(500);
    }
    const all = (await http().get(MR).set(as('ravi'))).body.data;
    const total = Array.isArray(all?.data) ? all.data.length : Array.isArray(all) ? all.length : 0;
    for (const q of ['status[$ne]=x', 'search[$regex]=.*', 'status=draft%27%20or%201%3D1--', 'limit=-1', 'limit=1e9', 'page=-3', 'sort=;drop table users', "search=' OR '1'='1"]) {
      const res = await http().get(`${MR}?${q}`).set(as('ravi'));
      expect(res.status, q).toBeLessThan(500);
      const rows = Array.isArray(res.body?.data?.data) ? res.body.data.data.length : Array.isArray(res.body?.data) ? res.body.data.length : 0;
      expect(rows, q).toBeLessThanOrEqual(total);
    }
    expect(Number((await owner.query(`select count(*)::int as n from users`)).rows[0].n)).toBeGreaterThan(0);
  });
});
