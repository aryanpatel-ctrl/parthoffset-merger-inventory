/**
 * A document's readers see its history (owner decision 2026-10-30; SAP: the change documents from the document's
 * display): its change documents, its approvals and its flow open with its type's read rights (named where the type is
 * registered: an MR's readers, approvers and buyers, as the current app's MR page and activity timeline) for the
 * document's company and plant. A reader at another plant, or someone without the right, is refused (403, as the MR
 * module refuses them). audit_read for the whole tenant keeps every record's history. The messages and files of a
 * document read the same list.
 * Owner decisions of 2026-10-31: audit_read for the whole tenant opens any document's flow too; a master's readers see
 * its history (its own read right, held anywhere; other records that are not business documents, a user's, still
 * only with audit_read); on the Audit Logs screen a document's readers see everyone's changes on it; every document
 * type's messages for its readers; a quotation review read by its reviewers (quotationReview_approve) everywhere it is
 * read; whoever may decide an approval waiting for them sees that document's approvals.
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { DocumentTypeRegistry } from '../src/core/documents/document-types';
import { STATUS_FIGURES } from '../src/modules/dashboard/domain/dashboard-rules';
import { QR_READERS, QuotationReviewService } from '../src/modules/purchasing/quotation-review.service';
import { ShippingLabelService } from '../src/modules/dispatch/shipping-label.service';
import { ReorderService } from '../src/modules/stock/reorder.service';
import { StockAdjustmentService } from '../src/modules/stock/stock-adjustment.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { ClientsService } from '../src/modules/masters/clients.service';
import { ProcessOptionsService } from '../src/modules/masters/process-options.service';
import { ToolsService } from '../src/modules/masters/tools.service';
import { EVERYONES } from '../src/modules/users/domain/audit-views';
import { buyingSetup, inDays, registerTestJob } from './fixtures/purchasing';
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
/** Someone more with these rights at a plant (null: the whole tenant), who can also act through the services (s.inT, s.who) */
const member = async (userName: string, rights: string[], plantId: string | null) => {
  const hash = await bcrypt.hash('pw', 4);
  const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [s.t.tenantId, `${userName} role`, rights])).rows;
  const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [s.t.tenantId, userName, hash])).rows;
  await owner.query('insert into user_roles (tenant_id, user_id, role_id, company_id, plant_id) values ($1, $2, $3, $4, $5)', [s.t.tenantId, id, roleId, plantId ? s.t.companyId : null, plantId]);
  s.t.users[userName] = { id, token: (await http().post('/admin/auth/login').send({ userName, password: 'pw' })).body.accessToken };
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

  test('its approvals and its flow the same way; audit_read for the whole tenant opens any document\'s flow (owner decision 2026-10-31)', async () => {
    const mr = await s.approvedMr();
    const approvals = await get(`/approvals/document/${mr.id}`, tokenOf('ravi'));
    expect([approvals.status, approvals.body.data.map((r: { status: string }) => r.status)]).toEqual([200, ['approved']]);
    expect(await answer(`/approvals/document/${mr.id}`, 'anil')).toBe(200);
    for (const name of ['vipul', 'sunil']) {
      expect([name, await answer(`/approvals/document/${mr.id}`, name)]).toEqual([name, [403, `You do not have the right to see the approvals of ${mr.number} for this company / plant (${MR_READERS})`]]);
    }
    const flow = await get(`/documents/${mr.id}/flow`, tokenOf('meena'));
    expect([flow.status, flow.body.data.document.id, flow.body.data.flow.some((f: { docType: string }) => f.docType === 'TJOB')]).toEqual([200, mr.id, true]);
    // The auditor for the whole tenant follows it (it read the MR's history already); one for a plant only does not
    const audited = await get(`/documents/${mr.id}/flow`, more.anil);
    expect([audited.status, audited.body.data.flow]).toEqual([200, flow.body.data.flow]);
    for (const name of ['vipul', 'sunil', 'pallavi']) {
      expect([name, await answer(`/documents/${mr.id}/flow`, name)]).toEqual([name, [403, `You do not have the right to see the document flow of ${mr.number} for this company / plant (${MR_READERS})`]]);
    }
    expect(await answer('/documents/7b0e2f0c-1111-4222-8333-944455556666/flow', 'ravi')).toEqual([404, 'Document not found']);
  });

  test('a master (a supplier): its readers (supplier_read) or audit_read for the whole tenant; a record without readers of its own (a user): audit_read only', async () => {
    expect(await answer(`/documents/${s.t.local}/changes`, 'anil')).toBe(200);
    expect((await get(`/documents/${s.t.local}/changes`, more.anil)).body.data[0]).toMatchObject({ action: 'create' });
    const NO_SUPPLIER = [403, 'You do not have the right to see the change history of this supplier (supplier_read, or audit_read for the whole tenant)'];
    expect(await answer(`/documents/${s.t.local}/changes`, 'ravi')).toEqual(NO_SUPPLIER);
    expect(await answer(`/documents/${s.t.local}/changes`, 'pallavi')).toEqual(NO_SUPPLIER);
    // A user is not a master: audit_read for the whole tenant only, as before
    expect(await answer(`/documents/${s.t.users.ravi.id}/changes`, 'anil')).toBe(200);
    expect(await answer(`/documents/${s.t.users.ravi.id}/changes`, 'ravi')).toEqual([403, 'You do not have the right to do this (audit_read)']);
    expect(await answer(`/documents/${s.t.users.ravi.id}/changes`, 'pallavi')).toEqual([403, 'The change log needs the right audit_read for the whole tenant']);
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

describe("a master's history for its readers (owner decision 2026-10-31)", () => {
  test("each master by its own read right, held anywhere (masters are the whole tenant's); a tool and a production option by their kind's; never by another master's right", async () => {
    // A supplier reader at Vapi: a master is the whole tenant's, so where the right is held does not matter (as its screen)
    await member('sanjay', ['supplier_read'], s.t.vapi);
    await member('ishaan', ['item_read'], null);
    await member('carol', ['client_read'], s.t.ahd);
    await member('emma', ['embossBlock_read'], s.t.ahd);
    await member('cody', ['coating_read'], s.t.ahd);
    const made = await s.inT(async (ctx) => {
      const tools = app.get(ToolsService);
      const options = app.get(ProcessOptionsService);
      const client = await app.get(ClientsService).create(ctx, { name: 'Sun Pharma Ltd', gstin: '27AAPFU0939F1ZV', addresses: [{ kind: 'office', address: '17 B Mahal Industrial Estate', state: 'Maharashtra', city: 'Mumbai', district: 'Mumbai', pincode: '400093' }] });
      return {
        client: client.id,
        block: (await tools.create(ctx, { kind: 'emboss_block', code: 'EB-1', name: 'Logo block', artworkNumber: 'PNT-40' })).id,
        die: (await tools.create(ctx, { kind: 'offset_die', code: 'OD-1', name: 'Carton die', artworkNumber: 'PNT-40' })).id,
        coating: (await options.create(ctx, { kind: 'coating', name: 'Gloss Varnish' })).id,
        lamination: (await options.create(ctx, { kind: 'lamination', name: 'Matt' })).id,
      };
    });
    const history = async (id: string, name: string) => {
      const res = await get(`/documents/${id}/changes`, tokenOf(name));
      return res.status === 200 ? res.body.data.map((c: { action: string }) => c.action) : [res.status, res.body.message];
    };
    const refused = (what: string, rights: string) => [403, `You do not have the right to see the change history of this ${what} (${rights}, or audit_read for the whole tenant)`];
    expect([await history(s.t.local, 'sanjay'), await history(s.t.paper, 'ishaan'), await history(made.client, 'carol'), await history(made.block, 'emma'), await history(made.coating, 'cody')])
      .toEqual([['create'], ['create'], ['create'], ['create'], ['create']]);
    // The same as the auditor's
    expect((await get(`/documents/${made.block}/changes`, tokenOf('emma'))).body.data).toEqual((await get(`/documents/${made.block}/changes`, more.anil)).body.data);
    // Another master's right is not this one's; nor an MR reader's, nor an auditor's for one plant only
    expect(await history(s.t.paper, 'sanjay')).toEqual(refused('item', 'item_read'));
    expect(await history(s.t.local, 'ishaan')).toEqual(refused('supplier', 'supplier_read'));
    expect(await history(made.client, 'ravi')).toEqual(refused('client', 'client_read'));
    expect(await history(made.client, 'pallavi')).toEqual(refused('client', 'client_read'));
    // A tool or option of another kind: that kind's own right
    expect(await history(made.die, 'emma')).toEqual(refused('tool', 'offsetDie_read'));
    expect(await history(made.lamination, 'cody')).toEqual(refused('production option', 'lamination_read'));
    // Its approvals (a master has none) open the same way
    expect([await answer(`/approvals/document/${s.t.local}`, 'sanjay'), await answer(`/approvals/document/${s.t.local}`, 'ishaan')])
      .toEqual([200, [403, 'You do not have the right to see the approvals of this supplier (supplier_read, or audit_read for the whole tenant)']]);

    // Every master has its readers; so do batches, reorder levels and shipping labels (owner decision 2026-10-31, for
    // their company or plant); other records have none (audit_read only)
    const registry = app.get(DocumentTypeRegistry);
    expect(['BATCH', 'ITEM_REORDER', 'SHIPPING_LABEL'].map((type) => [type, registry.recordType(type)?.readRights, typeof registry.recordType(type)?.canRead])).toEqual([
      ['BATCH', ['stock_read'], 'function'], ['ITEM_REORDER', ['stock_read'], 'function'], ['SHIPPING_LABEL', ['shippingLabel_read'], 'function'],
    ]);
    expect(['ITEM', 'SUPPLIER', 'PAPER_TYPE', 'CATEGORY', 'ORDER_MODE', 'CLIENT', 'PRODUCT', 'MACHINE', 'TOOL', 'PROCESS_OPTION'].map((type) => [type, registry.recordType(type)?.readRights])).toEqual([
      ['ITEM', ['item_read']], ['SUPPLIER', ['supplier_read']], ['PAPER_TYPE', ['paperType_read']], ['CATEGORY', ['category_read']], ['ORDER_MODE', ['orderMode_read']],
      ['CLIENT', ['client_read']], ['PRODUCT', ['product_read']], ['MACHINE', ['machine_read']],
      ['TOOL', ['printingPlate_read', 'coatingPlate_read', 'offsetDie_read', 'embossBlock_read', 'foilsBlock_read', 'machine_read']], ['PROCESS_OPTION', ['coating_read', 'lamination_read', 'binding_read', 'pesting_read', 'emboss_type_read', 'foil_type_read', 'box_style_read', 'nvz_read', 'label_type_read', 'prepress_check_read']],
    ]);
    expect(['USER', 'ROLE', 'DEPARTMENT', 'DESIGNATION', 'COMPANY', 'PLANT', 'STORAGE_LOCATION', 'SETTING', 'APPROVAL_RULE', 'MR']
      .filter((type) => registry.recordType(type))).toEqual([]);

    // Another company's supplier reader sees nothing of ours (its change documents are not theirs to find)
    const [{ id: bravo }] = (await owner.query(`insert into tenants (code, name) values ('bravo', 'Bravo') returning id`)).rows;
    const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'Buyer', '{supplier_read}') returning id`, [bravo])).rows;
    const [{ id: boris }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, 'boris', 'Boris', $2) returning id`, [bravo, await bcrypt.hash('pw', 4)])).rows;
    await owner.query('insert into user_roles (tenant_id, user_id, role_id) values ($1, $2, $3)', [bravo, boris, roleId]);
    const borisToken = (await http().post('/admin/auth/login').send({ userName: 'boris', password: 'pw', company: 'bravo' })).body.accessToken;
    const theirs = await get(`/documents/${s.t.local}/changes`, borisToken);
    expect([theirs.status, theirs.body.message]).toEqual([403, 'You do not have the right to do this (audit_read)']);
  });
});

describe("the Audit Logs screen's view of one document (owner decision 2026-10-31)", () => {
  test("its readers see everyone's changes on it, by whoever made them; anyone else (another plant, no right) their own; the rest of the log stays their own", async () => {
    const mr = await s.approvedMr();
    await member('dina', ['deletelogs_read', 'materialRequisition_read'], s.t.ahd);
    await member('vimal', ['deletelogs_read', 'materialRequisition_read'], s.t.vapi);
    await member('dev', ['deletelogs_read'], s.t.ahd);
    await member('suma', ['deletelogs_read', 'supplier_read'], null);
    const rows = async (path: string, name: string) => {
      const res = await get(path, tokenOf(name));
      return res.status === 200 ? res.body.data.data.map((r: { action: string; user: { name: string } | null }) => [r.action, r.user?.name ?? null]) : [res.status, res.body.message];
    };
    const all = (await owner.query('select action, user_id from change_log where doc_id = $1 order by seq desc', [mr.id])).rows;
    const byName = Object.fromEntries(Object.entries(s.t.users).map(([name, u]) => [u.id, name]));
    expect(await rows(`/audit/documents/${mr.id}?limit=100`, 'dina')).toEqual(all.map((r) => [r.action, byName[r.user_id] ?? null]));
    expect(new Set(all.map((r) => byName[r.user_id]))).toEqual(new Set(['ravi', 'meena']));
    // By who made them: Ravi's
    expect(await rows(`/audit/documents/${mr.id}?limit=100&userId=${s.t.users.ravi.id}`, 'dina')).toEqual(all.filter((r) => r.user_id === s.t.users.ravi.id).map((r) => [r.action, 'ravi']));
    // A reader at Vapi, or someone without an MR right: their own changes on it only (none), and nobody else's by name
    for (const name of ['vimal', 'dev']) {
      expect([name, await rows(`/audit/documents/${mr.id}`, name)]).toEqual([name, []]);
      expect([name, await rows(`/audit/documents/${mr.id}?userId=${s.t.users.ravi.id}`, name)]).toEqual([name, [403, EVERYONES]]);
    }
    // The MR's readers without the Audit Logs right: the screen stays closed (they read its history at /documents/:id/changes)
    expect(await rows(`/audit/documents/${mr.id}`, 'ravi')).toEqual([403, 'You do not have the right to do this (deletelogs_read)']);
    // The rest of the log stays their own
    expect(await rows('/audit/changes?limit=100', 'dina')).toEqual([]);
    expect(await rows(`/audit/changes?docId=${mr.id}`, 'dina')).toEqual([]);
  });

  test("a master's readers see everyone's changes on the master (owner decision 2026-10-31: client_read for a client …); deletelogs_read is still needed; without the master's right, their own", async () => {
    await member('suma', ['deletelogs_read', 'supplier_read'], s.t.vapi);
    await member('dev', ['deletelogs_read'], s.t.ahd);
    await member('sid', ['supplier_read', 'supplier_update'], null);
    const rows = async (path: string, name: string) => {
      const res = await get(path, tokenOf(name));
      return res.status === 200 ? res.body.data.data.map((r: { action: string; user: { name: string } | null }) => [r.action, r.user?.name ?? null]) : [res.status, res.body.message];
    };
    // Sid (no Audit Logs right) changes the supplier: Suma reads his change and its creation, as its history shows them
    expect((await http().patch(`/admin/suppliers/${s.t.local}`).set('Authorization', `Bearer ${tokenOf('sid')}`).send({ city: 'Gandhinagar' })).status).toBe(200);
    const history = (await get(`/documents/${s.t.local}/changes`, tokenOf('suma'))).body.data.map((c: { action: string }) => c.action);
    expect(history).toEqual(['create', 'update']);
    expect(await rows(`/audit/documents/${s.t.local}`, 'suma')).toEqual([['update', 'sid'], ['create', null]]);
    expect(await rows(`/audit/documents/${s.t.local}?userId=${s.t.users.sid.id}`, 'suma')).toEqual([['update', 'sid']]);
    // Someone with the screen's right but not the supplier's: their own changes only, nobody else's by name
    expect(await rows(`/audit/documents/${s.t.local}`, 'dev')).toEqual([]);
    expect(await rows(`/audit/documents/${s.t.local}?userId=${s.t.users.sid.id}`, 'dev')).toEqual([403, EVERYONES]);
    // The master's right without the screen's: the screen stays closed (its history is at /documents/:id/changes)
    expect(await rows(`/audit/documents/${s.t.local}`, 'sid')).toEqual([403, 'You do not have the right to do this (deletelogs_read)']);
    // Another master's right is not this one's: an item's history with supplier_read stays their own
    expect(await rows(`/audit/documents/${s.t.paper}`, 'suma')).toEqual([]);
    // The rest of the log stays her own
    expect(await rows('/audit/changes?limit=100', 'suma')).toEqual([]);
  });
});

describe('records of a company with readers of their own (owner decision 2026-10-31): batches, reorder levels, shipping labels', () => {
  test("a batch's history: stock_read for its company, or at a plant where it has a lot; not at another plant, not with another right", async () => {
    await member('ahdStock', ['stock_read', 'deletelogs_read'], s.t.ahd);
    await member('vapiStock', ['stock_read', 'deletelogs_read'], s.t.vapi);
    await member('coStock', ['stock_read'], null);
    await s.inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: s.t.ink, storageLocationId: s.t.store, batch: 'INK-7', quantity: 4, rate: 450, expiryDate: inDays(90) }] }), 'ravi');
    const [{ id: batchId }] = (await owner.query(`select id from stock_batches where batch = 'INK-7'`)).rows;
    const history = async (name: string) => {
      const res = await get(`/documents/${batchId}/changes`, tokenOf(name));
      return res.status === 200 ? res.body.data.map((c: { action: string }) => c.action) : [res.status, res.body.message];
    };
    expect([await history('ahdStock'), await history('coStock'), await history('anil')]).toEqual([['create'], ['create'], ['create']]);
    const refused = [403, 'You do not have the right to see the change history of this batch for its company / plant (stock_read, or audit_read for the whole tenant)'];
    // Vapi holds none of it; an MR approver at Ahmedabad has no stock right; an auditor for one plant only is not the whole tenant's
    expect([await history('vapiStock'), await history('meena'), await history('pallavi')]).toEqual([refused, refused, refused]);
    // Ravi posted it (stock_read at Ahmedabad): he reads it as its plant's stock reader
    expect(await history('ravi')).toEqual(['create']);
    // Its approvals (none) open the same way, and on the Audit Logs screen its readers see everyone's changes on it
    expect([await answer(`/approvals/document/${batchId}`, 'ahdStock'), await answer(`/approvals/document/${batchId}`, 'vapiStock')])
      .toEqual([200, [403, 'You do not have the right to see the approvals of this batch for its company / plant (stock_read, or audit_read for the whole tenant)']]);
    const audit = async (name: string) => (await get(`/audit/documents/${batchId}`, tokenOf(name))).body.data.data.map((r: { action: string }) => r.action);
    expect([await audit('ahdStock'), await audit('vapiStock')]).toEqual([['create'], []]);
  });

  test("a reorder level's: stock_read anywhere in its company (a level is the whole company's); a shipping label's: shippingLabel_read for its company and plant", async () => {
    await member('vapiStock', ['stock_read'], s.t.vapi);
    await member('lena', ['shippingLabel_read', 'shippingLabel_create'], s.t.ahd);
    await member('vapiLabels', ['shippingLabel_read'], s.t.vapi);
    // A reorder level is set for the whole company: by someone who holds stock_update for it
    await member('stocker', ['stock_read', 'stock_update'], null);
    const rule = await s.inT(async (ctx) => app.get(ReorderService).createRule(ctx, await s.who('stocker'), { companyId: s.t.companyId, itemId: s.t.ink, reorderLevel: 10, reorderQty: 20, leadTimeDays: 3 }), 'stocker');
    const label = await s.inT((ctx) => app.get(ShippingLabelService).create(ctx, { plantId: s.t.ahd, companyName: 'Delta Labs Ltd', senderCompanyName: 'Acme Cartons', productName: 'Delta 10 carton', packing: 'Loose', quantity: 1200, totalBoxes: 3, shippingAddress: 'Mumbai Central', billingAddress: 'Naroda GIDC, Ahmedabad' }), 'lena');
    const history = async (id: string, name: string) => {
      const res = await get(`/documents/${id}/changes`, tokenOf(name));
      return res.status === 200 ? res.body.data.map((c: { action: string }) => c.action) : [res.status, res.body.message];
    };
    // The reorder level: its company's stock readers at either plant
    expect([await history(rule.id, 'stocker'), await history(rule.id, 'vapiStock'), await history(rule.id, 'ravi'), await history(rule.id, 'anil')]).toEqual([['create'], ['create'], ['create'], ['create']]);
    expect(await history(rule.id, 'lena')).toEqual([403, 'You do not have the right to see the change history of this reorder level for its company / plant (stock_read, or audit_read for the whole tenant)']);
    // The shipping label: its plant's label readers only
    expect([await history(label.id, 'lena'), await history(label.id, 'anil')]).toEqual([['create'], ['create']]);
    const noLabel = [403, 'You do not have the right to see the change history of this shipping label for its company / plant (shippingLabel_read, or audit_read for the whole tenant)'];
    expect([await history(label.id, 'vapiLabels'), await history(label.id, 'stocker')]).toEqual([noLabel, noLabel]);
  });
});

describe("every document type's messages for its readers (owner decision 2026-10-31)", () => {
  test("a stock adjustment's (not a type with files): its readers at its plant; read only, no other route", async () => {
    await member('maker', ['stockAdjustment_create', 'stockAdjustment_update', 'stockAdjustment_read'], s.t.ahd);
    await member('vasu', ['stockAdjustment_read'], s.t.vapi);
    const adjustments = app.get(StockAdjustmentService);
    const adj = await s.inT(async (ctx) => adjustments.create(ctx, { plantId: s.t.ahd, reasonCode: 'damaged', adjustmentType: 'correction', reasonText: 'found in the store', lines: [{ itemId: s.t.ink, storageLocationId: s.t.store, batch: 'C-1', quantity: 2, rate: 450 }] }, await s.who('maker')), 'maker');
    const res = await get(`/documents/${adj.id}/messages`, tokenOf('maker'));
    expect([res.status, res.body.data.data]).toEqual([200, []]);
    expect(await answer(`/documents/${adj.id}/messages`, 'vasu')).toEqual([403, `You do not have the right to see ${adj.number} for this company / plant (stockAdjustment_read)`]);
    expect(await answer(`/documents/${adj.id}/messages`, 'ravi')).toEqual([403, `You do not have the right to see ${adj.number} for this company / plant (stockAdjustment_read)`]);
    // Read only: nothing is posted to a document's messages; its files stay the file types' only
    expect((await http().post(`/admin/documents/${adj.id}/messages`).set('Authorization', `Bearer ${tokenOf('maker')}`).send({})).status).toBe(404);
    expect(await answer(`/documents/${adj.id}/files`, 'maker')).toEqual([422, 'Files are kept only for MR, PRQ, JMD, RFQ, PO, GRN, JS, AW, CPO, DSP']);
  });
});

describe('a quotation review read by its reviewers too (owner decision 2026-10-31)', () => {
  test('quotationReview_approve opens its page, its count on the dashboard and its history at its plant; not at another plant or without either right', async () => {
    await member('kiran', ['quotationReview_approve', 'dashboard_read'], s.t.ahd);
    await member('varun', ['quotationReview_approve', 'dashboard_read'], s.t.vapi);
    await member('dhruv', ['dashboard_read'], s.t.ahd);
    const { rfq } = await s.sentRfq();
    await s.quote(rfq.id, { supplierId: s.t.local, validUntil: inDays(10), lines: [{ rfqLineId: rfq.lines[0].id, rate: 9.2, gstPercent: 12 }] });
    const review = await s.inT(async (ctx) => app.get(QuotationReviewService).sendRfqForReview(ctx, rfq.id, await s.who('nita')), 'nita');
    const page = await get(`/quotation-reviews/${review.id}`, tokenOf('kiran'));
    expect([page.status, page.body.data.id, page.body.data.status]).toEqual([200, review.id, 'pending']);
    // The same review for its buyer; only what each may do on it differs (the reviewer chooses, the buyer reads)
    const none = { select: false, undoSelection: false, sendForPo: false, sendBack: false, cancel: false, dropAward: false, reaward: false };
    expect([page.body.data.canSelect, page.body.data.actions]).toEqual([true, { ...none, select: true, sendBack: true, cancel: true }]);
    expect((await get(`/quotation-reviews/${review.id}`, tokenOf('nita'))).body.data).toEqual({ ...page.body.data, canSelect: false, actions: none });
    expect(await answer(`/quotation-reviews/${review.id}`, 'varun')).toEqual([403, 'You do not have the right to see this review for this company / plant (quotationReview_read or quotationReview_approve)']);
    expect(await answer(`/quotation-reviews/${review.id}`, 'ravi')).toEqual([403, 'You do not have the right to do this (quotationReview_read or quotationReview_approve)']);
    // The dashboard's count of reviews waiting: at the reviewer's plant; none at Vapi; left out without either right
    const waiting = async (name: string) => (await get('/dashboard/summary', tokenOf(name))).body.data.inventory.quotationReviewsPending;
    expect([await waiting('kiran'), await waiting('varun'), await waiting('dhruv')]).toEqual([1, 0, null]);
    // Its history, as its type's readers
    expect(await answer(`/documents/${review.id}/changes`, 'kiran')).toBe(200);
    expect((await get(`/documents/${review.id}/changes`, tokenOf('varun'))).status).toBe(403);
    // One list of its readers: the page's, the dashboard's and its type's
    expect(app.get(DocumentTypeRegistry).get('QR').readRights).toEqual(QR_READERS);
    expect(STATUS_FIGURES.find((f) => f.key === 'quotationReviewsPending')?.rights).toEqual(QR_READERS);
  });
});

describe('an approval seen by whoever may decide it (owner decision 2026-10-31)', () => {
  test("a stock adjustment's approvals: its approver without its read right while it waits for them; not at another plant, not on their own without the _own right, not once decided", async () => {
    await member('maker', ['stockAdjustment_create', 'stockAdjustment_update', 'stockAdjustment_read'], s.t.ahd);
    await member('aditi', ['stockAdjustment_approve'], s.t.ahd);
    await member('vinod', ['stockAdjustment_approve'], s.t.vapi);
    await member('sejal', ['stockAdjustment_create', 'stockAdjustment_update', 'stockAdjustment_approve'], s.t.ahd);
    const adjustments = app.get(StockAdjustmentService);
    const raise = async (by: string) => {
      const adj = await s.inT(async (ctx) => adjustments.create(ctx, { plantId: s.t.ahd, reasonCode: 'damaged', adjustmentType: 'correction', reasonText: 'found in the store', lines: [{ itemId: s.t.ink, storageLocationId: s.t.store, batch: 'C-1', quantity: 2, rate: 450 }] }, await s.who(by)), by);
      await s.inT(async (ctx) => adjustments.submit(ctx, adj.id, await s.who(by)), by);
      return adj;
    };
    const adj = await raise('maker');
    const refused = (what: string, number: string) => [403, `You do not have the right to see ${what} ${number} for this company / plant (stockAdjustment_read)`];
    const approvals = await get(`/approvals/document/${adj.id}`, tokenOf('aditi'));
    expect([approvals.status, approvals.body.data.map((r: { status: string; amount: number }) => [r.status, r.amount])]).toEqual([200, [['pending', 900]]]);
    expect((await get(`/approvals/document/${adj.id}`, tokenOf('maker'))).body.data).toEqual(approvals.body.data);
    // Its approvals only: its history still needs its read right
    expect(await answer(`/documents/${adj.id}/changes`, 'aditi')).toEqual(refused('the change history of', adj.number));
    // An approver at another plant, or someone with no right to it: refused as before
    expect(await answer(`/approvals/document/${adj.id}`, 'vinod')).toEqual(refused('the approvals of', adj.number));
    expect(await answer(`/approvals/document/${adj.id}`, 'ravi')).toEqual(refused('the approvals of', adj.number));
    // Your own without the _own right is not yours to decide, so not yours to see; another approver may
    const own = await raise('sejal');
    expect(await answer(`/approvals/document/${own.id}`, 'sejal')).toEqual(refused('the approvals of', own.number));
    expect(await answer(`/approvals/document/${own.id}`, 'aditi')).toBe(200);
    // Decided: it no longer waits for her, but she keeps sight of the approval she decided (owner decision 2026-10-31,
    // SAP: the workflow log is visible to its participants); its history still needs its read right
    await s.inT(async (ctx) => adjustments.decide(ctx, await s.who('aditi'), adj.id, 'approve'), 'aditi');
    const after = await get(`/approvals/document/${adj.id}`, tokenOf('aditi'));
    expect([after.status, after.body.data]).toEqual([200, (await get(`/approvals/document/${adj.id}`, tokenOf('maker'))).body.data]);
    expect(after.body.data.map((r: { status: string; decisions: { userId: string; decision: string }[] }) => [r.status, r.decisions.map((d) => [d.userId, d.decision])]))
      .toEqual([['approved', [[s.t.users.aditi.id, 'approve']]]]);
    expect(await answer(`/documents/${adj.id}/changes`, 'aditi')).toEqual(refused('the change history of', adj.number));
    // Nobody else gains it: an approver who took no part, at another plant, or someone without a right
    expect(await answer(`/approvals/document/${adj.id}`, 'vinod')).toEqual(refused('the approvals of', adj.number));
    expect(await answer(`/approvals/document/${adj.id}`, 'ravi')).toEqual(refused('the approvals of', adj.number));
  });

  test('a past decider sees only the approval they took part in, not a later one decided by others; while one waits for them, all of them', async () => {
    await member('maker', ['stockAdjustment_create', 'stockAdjustment_update', 'stockAdjustment_read'], s.t.ahd);
    await member('aditi', ['stockAdjustment_approve'], s.t.ahd);
    await member('bhavin', ['stockAdjustment_approve'], s.t.ahd);
    const adjustments = app.get(StockAdjustmentService);
    const adj = await s.inT(async (ctx) => adjustments.create(ctx, { plantId: s.t.ahd, reasonCode: 'damaged', adjustmentType: 'correction', reasonText: 'found in the store', lines: [{ itemId: s.t.ink, storageLocationId: s.t.store, batch: 'C-1', quantity: 2, rate: 450 }] }, await s.who('maker')), 'maker');
    await s.inT(async (ctx) => adjustments.submit(ctx, adj.id, await s.who('maker')), 'maker');
    await s.inT(async (ctx) => adjustments.decide(ctx, await s.who('aditi'), adj.id, 'reject', 'count it again'), 'aditi');
    // Sent again after the rejection: a new approval, waiting for both approvers; Aditi sees every approval meanwhile
    await s.inT(async (ctx) => adjustments.submit(ctx, adj.id, await s.who('maker')), 'maker');
    const statuses = async (name: string) => (await get(`/approvals/document/${adj.id}`, tokenOf(name))).body.data.map((r: { status: string }) => r.status);
    expect([await statuses('aditi'), await statuses('bhavin'), await statuses('maker')]).toEqual([['pending', 'rejected'], ['pending', 'rejected'], ['pending', 'rejected']]);
    // Bhavin decides the new one: Aditi took no part in it, so she sees only the one she rejected; Bhavin his
    await s.inT(async (ctx) => adjustments.decide(ctx, await s.who('bhavin'), adj.id, 'approve'), 'bhavin');
    expect([await statuses('aditi'), await statuses('bhavin'), await statuses('maker')]).toEqual([['rejected'], ['approved'], ['approved', 'rejected']]);
    const mine = (await get(`/approvals/document/${adj.id}`, tokenOf('aditi'))).body.data[0];
    expect([mine.status, mine.decisions.map((d: { decision: string; comment: string }) => [d.decision, d.comment])]).toEqual(['rejected', [['reject', 'count it again']]]);
  });
});
