/**
 * The return lists (BACKEND-SHARED-07, audit 2026-11-30: were fixed words in compat old-enums): a return's supplier
 * decision, a cancelled return's goods, where a material return goes, a GRN line's QC result, an issue slip full or
 * part, the purchase return and debit note type. Their codes are the platform's steps; their words, and whether a
 * choice is offered, are Master › Reasons'. The enums route serves them; a choice turned off is refused.
 */
import type { INestApplication } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { DomainError } from '../src/core/domain-error';
import { Ctx, DbService } from '../src/db/db.service';
import { inventoryEnums } from '../src/compat/inventory/stock/old-enums';
import { AuthService } from '../src/modules/auth/auth.service';
import { assertOffered } from '../src/modules/masters/reason-views';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let token: string;
let tenantId: string;
const R = '/inventory/reasons';

const admin = () => ({
  get: (path: string) => http().get(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`),
  post: (path: string, body: object = {}) => http().post(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
});
const inTenant = async <T>(work: (ctx: Ctx) => Promise<T>) => {
  const who = await app.get(AuthService).principal(token);
  return app.get(DbService).inContext({ tenantId, userId: who.userId }, work);
};
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: Error) => (e instanceof DomainError ? e.message : `not a refusal: ${e.message}`));
const enums = async () => (await admin().get('/inventory/settings/enums')).body.data;
/** A fixed kind's row: adding its own code brings in the starting list, with the words given */
const own = async (kind: string, code: string, label: string) => (await admin().post(R, { kind, code, label })).body.data;

beforeAll(async () => { ({ app, http } = await startApp()); });
afterAll(async () => { await app.close(); });
beforeEach(async () => {
  const s = (await http().post('/__test/reset')).body;
  token = s.token;
  tenantId = (await app.get(AuthService).principal(token)).tenantId;
});

describe('the return lists come from Master › Reasons', () => {
  test('the enums route serves them in the words the screens showed, every one offered; the code keeps no copy', async () => {
    const e = await enums();
    const pairs = (list: { value: string; label: string; active: boolean }[]) => list.map((o) => [o.value, o.label, o.active]);
    expect(pairs(e.returnDecisions)).toEqual([['replacement', 'Send replacement goods', true], ['debit_note', 'Accept a debit note', true]]);
    expect(pairs(e.returnDispositions)).toEqual([['kept', 'Kept', true], ['scrapped', 'Scrapped', true]]);
    expect(pairs(e.issueReturnTargets)).toEqual([['stock', 'Back to stock (usable)', true], ['quarantine', 'Quarantine (rejected at the machine)', true]]);
    expect(pairs(e.qcStatuses)).toEqual([['pending', 'Not checked', true], ['passed', 'Accepted', true], ['partial', 'Partly rejected', true], ['failed', 'Rejected', true]]);
    expect(pairs(e.issueTypes)).toEqual([['full', 'Full', true], ['partial', 'Partial', true]]);
    expect(pairs(e.returnTypes)).toEqual([['rejection', 'Rejected at quality check', true]]);
    expect(pairs(e.debitNoteTypes)).toEqual([['rejection', 'Rejected goods', true], ['discount', 'Discount on goods kept', true]]);
    const fixed = ['returnDecisions', 'returnDispositions', 'issueReturnTargets', 'qcStatuses', 'issueTypes', 'returnTypes', 'debitNoteTypes'];
    expect(fixed.filter((k) => k in inventoryEnums())).toEqual([]);
  });

  test('the database takes the new kinds (migration 0198)', async () => {
    const kinds = await inTenant(async (ctx) => (await ctx.tx.execute<{ def: string }>(sql`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'reasons_kind'`)).rows[0].def);
    for (const k of ['return_decision', 'return_disposition', 'issue_return_target', 'qc_status', 'issue_type', 'return_type', 'debit_note_type']) expect(kinds).toContain(`'${k}'`);
  });

  test('words change; no other code; a result is never off; a choice turned off is not offered and refused, one stays on', async () => {
    // No code beyond the platform's steps
    expect((await admin().post(R, { kind: 'return_decision', code: 'CREDIT', label: 'Credit' })).body.message)
      .toBe("Supplier's decision on a return: its codes are the platform's steps (REPLACEMENT, DEBIT_NOTE); change their words or turn one off instead");
    // New words: the enums say them
    const quarantine = await own('issue_return_target', 'QUARANTINE', 'Quarantine (damaged)');
    expect((await enums()).issueReturnTargets.find((o: { value: string }) => o.value === 'quarantine')).toEqual({ value: 'quarantine', label: 'Quarantine (damaged)', active: true });
    // Turned off: shown with its words, not offered, refused
    expect((await admin().post(`${R}/${quarantine._id}/status`, { status: 0 })).body.data.status).toBe(0);
    expect((await enums()).issueReturnTargets.map((o: { value: string; active: boolean }) => [o.value, o.active])).toEqual([['stock', true], ['quarantine', false]]);
    expect(await refusal(inTenant((ctx) => assertOffered(ctx, 'issue_return_target', 'quarantine')))).toBe('"Quarantine (damaged)" is turned off (Master › Reasons › Material return: back to)');
    expect(await refusal(inTenant((ctx) => assertOffered(ctx, 'issue_return_target', 'stock')))).toBeNull();
    // The last one on stays on
    const stock = (await admin().get(`${R}?kind=issue_return_target&status=all`)).body.data.find((r: { code: string }) => r.code === 'STOCK');
    expect((await admin().post(`${R}/${stock._id}/status`, { status: 0 })).body.message).toBe('Back to stock (usable) is the last one offered (Material return: back to): at least one stays on');
    // A result the platform works out: its words change, it is never off
    const passed = await own('qc_status', 'PASSED', 'Passed QC');
    expect((await enums()).qcStatuses.find((o: { value: string }) => o.value === 'passed').label).toBe('Passed QC');
    expect((await admin().post(`${R}/${passed._id}/status`, { status: 0 })).body.message).toBe('Passed QC is a result the platform works out: its words can change, it cannot be turned off');
  });
});
