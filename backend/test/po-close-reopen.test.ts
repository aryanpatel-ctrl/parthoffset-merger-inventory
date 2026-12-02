/**
 * P4 item 4 (ERPNext comparison 2026-12-01): a PO's Close and Re-open, as ERPNext's Purchase Order update_status
 * ('Closed' / 'Submitted'). Close: a sent or partly received PO stops expecting the rest (no longer on order, nothing
 * more received on it), with a reason; refused while a GRN not done receives on it. Re-open: a closed PO back to the
 * status its figures give (sent, partly received, received), refused for a PO that is not closed. Both need
 * purchaseOrder_update, are in the change log, and work over the screens' routes.
 */
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { legacyId } from '../src/compat/compat-ids';
import { poReopenAction } from '../src/modules/purchasing/domain/po-receipt-rules';
import { GrnService } from '../src/modules/receiving/grn.service';
import { MrService } from '../src/modules/stock/mr.service';
import { PoService } from '../src/modules/purchasing/po.service';
import { buyingSetup, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme', PUBLIC_APP_URL: 'http://localhost:3999' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => { s = await buyingSetup(app, owner, http); });

const as = (name: string) => ({ Authorization: `Bearer ${s.t.users[name].token}` });
const grns = () => app.get(GrnService);
const pos = () => app.get(PoService);
const call = (id: string, action: 'close' | 'reopen', body: object = {}, user = 'nita') => http().post(`/admin/purchase-orders/${id}/${action}`).set(as(user)).send(body);
const statusOf = async (id: string) => (await s.inT((ctx) => pos().get(ctx, id))).status;

describe('the status a closed PO re-opens to (domain)', () => {
  test('all in or closed short: received; something in: partly received; nothing yet: sent', () => {
    expect(poReopenAction(['received', 'closed_short'])).toBe('reopen_received');
    expect(poReopenAction(['received', 'open'])).toBe('reopen_receipt');
    expect(poReopenAction(['partially_received'])).toBe('reopen_receipt');
    expect(poReopenAction(['open', 'open'])).toBe('reopen_sent');
  });
});

describe('PO Close and Re-open (ERPNext update_status)', () => {
  test('a sent PO closed: no longer on order, nothing received on it; re-opened: sent again and on order; in the change log', async () => {
    const { po, mr } = await s.sentPo('local');
    const paper = po.lines[0];
    const onOrder = async () => (await s.inT((ctx) => app.get(MrService).figures(ctx, mr.id)))[0].figures.onOrder;
    expect(await onOrder()).toBe(3000);
    expect((await call(po.id, 'close', { reason: 'x' })).body.message).toBe('Give the reason for closing (at least 5 characters)');
    // The rights: a store keeper holds no purchaseOrder_update
    expect((await call(po.id, 'close', { reason: 'mill stopped' }, 'sunil')).status).toBe(403);
    const closed = await call(po.id, 'close', { reason: 'mill stopped the paper' });
    expect([closed.status, closed.body.data.status]).toEqual([201, 'closed']);
    expect(await onOrder()).toBe(0);
    expect((await call(po.id, 'close', { reason: 'mill stopped' })).body.message).toBe(`${po.number} is already closed`);
    // Nothing is received on a closed PO
    const refused = await s.inT(async (ctx) => grns().create(ctx, { poId: po.id, storageLocationId: s.t.store, lines: [{ poLineId: paper.id, quantity: 100 }] }, await s.who('sunil')), 'sunil').catch((e: Error) => e.message);
    expect(refused).toBe(`${po.number} is closed: nothing more is expected on it`);
    expect((await call(po.id, 'reopen', {}, 'sunil')).status).toBe(403);
    const reopened = await call(po.id, 'reopen', { note: 'supplier found stock' });
    expect([reopened.status, reopened.body.data.status]).toEqual([201, 'sent']);
    expect(await onOrder()).toBe(3000);
    // Both steps in the change log, the close with its reason
    const log = (await owner.query(`select changes, reason from change_log where doc_id = $1 and action = 'transition' order by seq`, [po.id])).rows
      .map((r: { changes: { field: string; from: string; to: string }[]; reason: string | null }) => [r.changes.find((c) => c.field === 'status')?.from, r.changes.find((c) => c.field === 'status')?.to, r.reason]);
    expect(log.slice(-2)).toEqual([['sent', 'closed', 'mill stopped the paper'], ['closed', 'sent', 'supplier found stock']]);
  });

  test('a partly received PO re-opens partly received; refused while a GRN not done receives on it; only a closed PO is re-opened', async () => {
    const { po } = await s.sentPo('local');
    const paper = po.lines[0];
    expect((await call(po.id, 'reopen')).body.message).toBe(`${po.number} is sent: only a closed PO is re-opened`);
    const grn = await s.inT(async (ctx) => grns().create(ctx, { poId: po.id, storageLocationId: s.t.store, lines: [{ poLineId: paper.id, quantity: 1000 }] }, await s.who('sunil')), 'sunil');
    expect((await call(po.id, 'close', { reason: 'mill stopped' })).body.message).toBe(`${po.number} has goods in a GRN not done yet: finish or cancel that GRN before closing`);
    await s.inT(async (ctx) => grns().sendToQc(ctx, grn.id, await s.who('sunil')), 'sunil');
    await s.inT(async (ctx) => grns().recordQc(ctx, await s.who('qadir'), grn.id, { lines: [{ lineId: grn.lines[0].id, accepted: 1000 }] }), 'qadir');
    expect(await statusOf(po.id)).toBe('partially_received');
    expect((await call(po.id, 'close', { reason: 'the rest is not needed' })).body.data.status).toBe('closed');
    expect((await call(po.id, 'reopen')).body.data.status).toBe('partially_received');
  });

  test('a draft is not closed; a held PO closed ends its hold', async () => {
    const draft = await s.sentPo('local', { send: false });
    expect((await call(draft.po.id, 'close', { reason: 'not needed' })).body.message).toBe('Draft PO is not sent yet: only a sent PO is closed (delete or cancel a draft)');
    const { po } = await s.sentPo('mumbai');
    await s.inT((ctx) => pos().hold(ctx, po.id, 'client payment pending'), 'nita');
    const closed = await call(po.id, 'close', { reason: 'client dropped the job' });
    expect(closed.body.data).toMatchObject({ status: 'closed', onHold: false });
  });

  test('over the screens\' routes: Close and Re-open with the current toasts\' messages', async () => {
    const { po } = await s.sentPo('local');
    const P = `/compat/admin/inventory/purchase-order/${legacyId(po.id)}`;
    const closed = await http().post(`${P}/close`).set(as('nita')).send({ reason: 'mill stopped the paper' });
    expect([closed.status, closed.body.message, closed.body.data.poStatus]).toEqual([200, `${po.number} is closed: the rest will not come`, 'closed']);
    const reopened = await http().post(`${P}/reopen`).set(as('nita')).send({});
    expect([reopened.status, reopened.body.message, reopened.body.data.poStatus]).toEqual([200, `${po.number} is re-opened: what is still due is expected again`, 'sent_to_vendor']);
    // Not closed: refused in the screens' words
    expect((await http().post(`${P}/reopen`).set(as('nita')).send({})).status).toBe(400);
  });
});
