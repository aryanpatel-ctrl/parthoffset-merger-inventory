/**
 * A document's readers see its history (owner decision 2026-10-30; SAP: the change documents from the document's
 * display): its change documents, its approvals and its flow open with its type's read rights (named where the type is
 * registered: an MR's readers, approvers and buyers, as the current app's MR page and activity timeline) for the
 * document's company and plant. A reader at another plant, or someone without the right, is refused (403, as the MR
 * module refuses them). audit_read for the whole tenant keeps every record's history; the records that are not
 * business documents (suppliers, users, masters) only with it. The messages and files of a document read the same list.
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { buyingSetup, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
/** More people: an MR reader at Vapi, an auditor for the whole tenant, an auditor at Ahmedabad only */
let more: Record<'vipul' | 'anil' | 'pallavi', string>;

const MR_READERS = 'materialRequisition_read or materialRequisition_approve or rfq_read';
const get = (path: string, token: string) => http().get(`/admin${path}`).set('Authorization', `Bearer ${token}`);
const tokenOf = (name: string) => (name in more ? more[name as keyof typeof more] : s.t.users[name].token);
const answer = async (path: string, name: string) => {
  const res = await get(path, tokenOf(name));
  return res.status === 200 ? 200 : [res.status, res.body.message];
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
  const person = async (userName: string, rights: string[], plantId: string | null) => {
    const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [s.t.tenantId, `${userName} role`, rights])).rows;
    const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [s.t.tenantId, userName, hash])).rows;
    await owner.query('insert into user_roles (tenant_id, user_id, role_id, company_id, plant_id) values ($1, $2, $3, null, $4)', [s.t.tenantId, id, roleId, plantId]);
    return (await http().post('/admin/auth/login').send({ userName, password: 'pw' })).body.accessToken as string;
  };
  more = {
    vipul: await person('vipul', ['materialRequisition_read', 'materialRequisition_approve'], s.t.vapi),
    anil: await person('anil', ['audit_read'], null),
    pallavi: await person('pallavi', ['audit_read'], s.t.ahd),
  };
});

describe("a document's history for its readers", () => {
  test("an MR's change documents: its readers, approvers and buyers at its plant; not at another plant, not without the right; audit_read sees all", async () => {
    const mr = await s.approvedMr();
    const all = await get(`/documents/${mr.id}/changes`, more.anil);
    expect(all.status).toBe(200);
    const actions = all.body.data.map((c: { action: string }) => c.action);
    expect(actions[0]).toBe('create');
    expect(actions).toContain('transition');
    // Ravi raised it, Meena approved it, Nita buys for it (rfq_read, as the current app's MR page): each sees all of it
    for (const name of ['ravi', 'meena', 'nita']) {
      const res = await get(`/documents/${mr.id}/changes`, tokenOf(name));
      expect([name, res.status, res.body.data]).toEqual([name, 200, all.body.data]);
    }
    // A reader at Vapi, someone with other rights only (Sunil: GRNs, POs), an auditor for one plant only: refused, as the MR's page refuses them
    for (const name of ['vipul', 'sunil', 'kavya', 'pallavi']) {
      expect([name, await answer(`/documents/${mr.id}/changes`, name)]).toEqual([name, [403, `You do not have the right to see the change history of ${mr.number} for this company / plant (${MR_READERS})`]]);
    }
  });

  test('its approvals and its flow the same way (the flow: its readers only)', async () => {
    const mr = await s.approvedMr();
    const approvals = await get(`/approvals/document/${mr.id}`, tokenOf('ravi'));
    expect([approvals.status, approvals.body.data.map((r: { status: string }) => r.status)]).toEqual([200, ['approved']]);
    expect(await answer(`/approvals/document/${mr.id}`, 'anil')).toBe(200);
    for (const name of ['vipul', 'sunil']) {
      expect([name, await answer(`/approvals/document/${mr.id}`, name)]).toEqual([name, [403, `You do not have the right to see the approvals of ${mr.number} for this company / plant (${MR_READERS})`]]);
    }
    const flow = await get(`/documents/${mr.id}/flow`, tokenOf('meena'));
    expect([flow.status, flow.body.data.document.id, flow.body.data.flow.some((f: { docType: string }) => f.docType === 'TJOB')]).toEqual([200, mr.id, true]);
    for (const name of ['vipul', 'sunil', 'anil']) {
      expect([name, await answer(`/documents/${mr.id}/flow`, name)]).toEqual([name, [403, `You do not have the right to see the document flow of ${mr.number} for this company / plant (${MR_READERS})`]]);
    }
    expect(await answer('/documents/7b0e2f0c-1111-4222-8333-944455556666/flow', 'ravi')).toEqual([404, 'Document not found']);
  });

  test('a record that is not a business document (a supplier): audit_read for the whole tenant only', async () => {
    expect(await answer(`/documents/${s.t.local}/changes`, 'anil')).toBe(200);
    expect((await get(`/documents/${s.t.local}/changes`, more.anil)).body.data[0]).toMatchObject({ action: 'create' });
    expect(await answer(`/documents/${s.t.local}/changes`, 'ravi')).toEqual([403, 'You do not have the right to do this (audit_read)']);
    expect(await answer(`/documents/${s.t.local}/changes`, 'pallavi')).toEqual([403, 'The change log needs the right audit_read for the whole tenant']);
    // Nothing by that id: the auditor's answer is empty, anyone else's the same refusal
    expect((await get('/documents/7b0e2f0c-1111-4222-8333-944455556666/changes', more.anil)).body.data).toEqual([]);
    expect(await answer('/documents/7b0e2f0c-1111-4222-8333-944455556666/changes', 'ravi')).toEqual([403, 'You do not have the right to do this (audit_read)']);
  });

  test("its messages read the same list (one source: the type's read rights)", async () => {
    const mr = await s.approvedMr();
    for (const name of ['ravi', 'meena', 'nita']) expect([name, await answer(`/documents/${mr.id}/messages`, name)]).toEqual([name, 200]);
    expect(await answer(`/documents/${mr.id}/messages`, 'vipul')).toEqual([403, `You do not have the right to see ${mr.number} for this company / plant (${MR_READERS})`]);
    expect((await get(`/documents/${mr.id}/messages`, tokenOf('sunil'))).status).toBe(403);
  });
});
