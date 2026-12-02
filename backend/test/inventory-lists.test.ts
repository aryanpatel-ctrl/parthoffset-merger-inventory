/**
 * The inventory documents' lists and their Excel exports, through their routes: MRs, RFQs, quotation reviews, POs,
 * GRNs (and the Quality Check list), purchase returns, debit notes, stock adjustments and stock counts. Each with the
 * current app's filters and search (dates, statuses with its list buttons' words, cancelled for Cancelled Records,
 * supplier / item / MR / RFQ / PO …, plant), paging, only the companies and plants where the caller holds the
 * document type's read right (403 without it anywhere), and the export: the same rows, in the same order, with the
 * export sheet's columns and file name, for the same query.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { AccessService } from '../src/core/authz/access.service';
import { DocumentTypeRegistry } from '../src/core/documents/document-types';
import { OrgService } from '../src/core/org/org.service';
import { GrnService } from '../src/modules/receiving/grn.service';
import { MR_READERS } from '../src/modules/stock/domain/mr-rules';
import { MrInput, MrService } from '../src/modules/stock/mr.service';
import { PoService } from '../src/modules/purchasing/po.service';
import { QR_READERS } from '../src/modules/purchasing/quotation-review.service';
import { PurchaseReturnService } from '../src/modules/receiving/purchase-return.service';
import { QuotationReviewService } from '../src/modules/purchasing/quotation-review.service';
import { RfqService } from '../src/modules/purchasing/rfq.service';
import { AdjustmentInput, StockAdjustmentService } from '../src/modules/stock/stock-adjustment.service';
import { CountInput, StockCountService } from '../src/modules/stock/stock-count.service';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { buyingSetup, inDays, refusal, registerTestJob } from './fixtures/purchasing';
import { DISPLAY_WORDS, processStepReportWord, WordSet } from '../src/common/display-words';
import { statusesOf } from '../src/core/documents/lifecycle';
import { PURCHASING_LIST_TABS } from '../src/modules/purchasing/purchasing-lists.service';
import { RECEIVING_LIST_TABS } from '../src/modules/receiving/receiving-lists.service';
import { STOCK_LIST_TABS } from '../src/modules/stock/stock-lists.service';

import { STEP_KINDS } from '../src/modules/process-steps/domain/process-step-rules';
import { expectCountsMatchList } from './fixtures/list-counts';
import { expectExportMatchesList } from './fixtures/list-export';
import { startApp } from './helpers';

/** Each list's tabs, from the module that owns the list */
const LIST_TABS = { ...STOCK_LIST_TABS, ...PURCHASING_LIST_TABS, ...RECEIVING_LIST_TABS };

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
let vapiStore: string;

const READS = ['materialRequisition_read', 'rfq_read', 'quotationReview_read', 'purchaseOrder_read', 'grn_read', 'purchaseReturn_read', 'debitNote_read', 'stockAdjustment_read', 'inventoryAudit_read'];
/** Besides the buying setup's users (all at Ahmedabad): the store's adjustments and counts, every reader at Vapi or everywhere, someone with none */
const EXTRA: [string, string[], 'ahd' | 'vapi' | null][] = [
  ['store', ['stockAdjustment_create', 'stockAdjustment_update', 'stockAdjustment_read', 'inventoryAudit_create', 'inventoryAudit_update', 'inventoryAudit_read', 'stock_read', 'stock_post'], 'ahd'],
  ['vapiAll', [...READS, 'materialRequisition_create', 'stockAdjustment_create', 'inventoryAudit_create'], 'vapi'],
  ['boss', READS, null],
  ['outsider', ['stock_read'], 'ahd'],
];

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => {
  s = await buyingSetup(app, owner, http);
  const hash = await bcrypt.hash('pw', 4);
  for (const [name, perms, plant] of EXTRA) {
    const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [s.t.tenantId, `${name} role`, perms])).rows;
    const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [s.t.tenantId, name, hash])).rows;
    await s.inT((ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId: plant ? s.t[plant] : null }));
    s.t.users[name] = { id, token: (await http().post('/admin/auth/login').send({ userName: name, password: 'pw' })).body.accessToken };
  }
  vapiStore = (await s.inT((ctx) => app.get(OrgService).createStorageLocation(ctx, { plantId: s.t.vapi, code: 'STORE', name: 'Vapi store' }))).id;
});

const as = (name: string) => ({ Authorization: `Bearer ${s.t.users[name].token}` });
const page = async (path: string, name: string) => {
  const res = await http().get(path).set(as(name));
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.data as { data: Record<string, unknown>[]; pagination: Record<string, unknown> };
};
/** The numbers a list gives (sorted), as this user */
const numbers = async (path: string, name: string) => (await page(path, name)).data.map((r) => String(r.number ?? r.label)).sort();
const refused = async (path: string, name: string) => {
  const res = await http().get(path).set(as(name));
  return [res.status, res.body.message];
};
const today = inDays(0);
const mrs = () => app.get(MrService);
const raise = (input: MrInput, by = 'ravi') => s.inT(async (ctx) => mrs().create(ctx, { plantId: s.t.ahd, ...input }, await s.who(by)), by);
const advance = (lines: MrInput['lines'], extra: MrInput = {}, by = 'ravi') => raise({ mrType: 'advance', purposeCategory: 'bulk_discount', lines, ...extra }, by);

describe('the routes and their rights', () => {
  test('MR and quotation review lists: any of the document type\'s read rights, as registered', () => {
    const types = app.get(DocumentTypeRegistry);
    expect(types.get('MR').readRights).toEqual(MR_READERS);
    expect(types.get('QR').readRights).toEqual(QR_READERS);
  });

  test('every inventory list and its export: 403 without the read right anywhere, an empty page where it is held but nothing is there', async () => {
    const lists = [
      ['/admin/material-requisitions', 'materialRequisition_read or materialRequisition_approve or rfq_read'], ['/admin/rfqs', 'rfq_read'],
      ['/admin/quotation-reviews', 'quotationReview_read or quotationReview_approve'], ['/admin/purchase-orders', 'purchaseOrder_read'], ['/admin/grns', 'grn_read'],
      ['/admin/purchase-returns', 'purchaseReturn_read'], ['/admin/debit-notes', 'debitNote_read'], ['/admin/stock-adjustments', 'stockAdjustment_read'], ['/admin/stock-counts', 'inventoryAudit_read'],
    ];
    for (const [path, right] of lists) {
      expect(await refused(path, 'outsider'), path).toEqual([403, `You do not have the right to do this (${right})`]);
      expect(await refused(`${path}/export`, 'outsider'), path).toEqual([403, `You do not have the right to do this (${right})`]);
      // Its tab counts: the same right; every tab 0 where it is held and nothing is there
      expect(await refused(`${path}/counts`, 'outsider'), path).toEqual([403, `You do not have the right to do this (${right})`]);
      const empty = (await http().get(`${path}/counts`).set(as('boss'))).body.data;
      expect([path, empty.total, Object.values(empty.byStatus).every((n) => n === 0), Object.values(empty.views).every((n) => n === 0)]).toEqual([path, 0, true, true]);
      expect(await page(path, 'boss')).toEqual({ data: [], pagination: { total: 0, page: 1, limit: 10, totalPages: 0, hasNextPage: false, hasPrevPage: false } });
      await expectExportMatchesList(http, path, as('boss'), ({
        '/admin/material-requisitions': 'materialRequisition', '/admin/rfqs': 'rfq', '/admin/quotation-reviews': 'quotationReview', '/admin/purchase-orders': 'purchaseOrder', '/admin/grns': 'grn',
        '/admin/purchase-returns': 'purchaseReturn', '/admin/debit-notes': 'debitNote', '/admin/stock-adjustments': 'stockAdjustment', '/admin/stock-counts': 'stockCount',
      } as const)[path as '/admin/rfqs']);
    }
    // Wrong filters are refused with what is wrong
    expect(await refused('/admin/material-requisitions?mrType=urgent', 'boss')).toEqual([422, 'The MR type is job, advance, supplementary, reorder ("urgent")']);
    expect(await refused('/admin/purchase-orders?fromDate=31-10-2026', 'boss')).toEqual([422, 'From date is a date like 2026-10-30 ("31-10-2026")']);
    expect(await refused('/admin/grns?fromDate=2026-10-31&toDate=2026-10-01', 'boss')).toEqual([422, 'To date can\'t be earlier than from date']);
    expect(await refused('/admin/purchase-orders?overdue=maybe', 'boss')).toEqual([422, 'Overdue is true or false ("maybe")']);
    expect(await refused('/admin/rfqs?supplierId=12', 'boss')).toEqual([422, expect.stringMatching(/supplier/)]);
    expect(await refused('/admin/stock-adjustments/export?reasonCode=stolen', 'boss')).toEqual([422, 'The reason is damaged, lost, found, expired, correction, opening, transfer, audit, other ("stolen")']);
    // The counts check their filters as the list does
    expect(await refused('/admin/material-requisitions/counts?mrType=urgent', 'boss')).toEqual([422, 'The MR type is job, advance, supplementary, reorder ("urgent")']);
    expect(await refused('/admin/material-requisitions/counts?reviewStatus=later', 'boss')).toEqual([422, 'The review tab is pending, in_process, approved, rejected, ended, all ("later")']);
    expect(await refused('/admin/purchase-orders/counts?overdue=maybe', 'boss')).toEqual([422, 'Overdue is true or false ("maybe")']);
  });
});

describe('the one display-words map (owner decision 2026-10-31)', () => {
  test('every status of every document type the lists show has its word in its set, a process step\'s in each kind\'s download too', () => {
    const types = app.get(DocumentTypeRegistry);
    const SETS: [string, WordSet][] = [
      ['OR', 'order'], ['SOB', 'sob'], ['AW', 'artwork'], ['JS', 'jobSheet'], ['JC', 'jobCard'], ['PS', 'processStep'], ['MR', 'mr'], ['RFQ', 'rfq'], ['QR', 'quotationReview'],
      ['PO', 'po'], ['GRN', 'grn'], ['PR', 'purchaseReturn'], ['DN', 'debitNote'], ['ADJ', 'stockAdjustment'], ['AUD', 'stockCount'],
    ];
    const missing = SETS.flatMap(([type, set]) => statusesOf(types.get(type).lifecycle).filter((st) => !Object.prototype.hasOwnProperty.call(DISPLAY_WORDS[set], st)).map((st) => `${type}: ${st}`));
    expect(missing).toEqual([]);
    const steps = statusesOf(types.get('PS').lifecycle);
    expect(Object.keys(STEP_KINDS).flatMap((kind) => steps.filter((status) => !processStepReportWord({ kind, status, currentRound: 1 })).map((st) => `${kind}: ${st}`))).toEqual([]);
  });
});

describe('MRs', () => {
  test('the MR list: its buttons\' words (a rejected line waiting: Rejected), type, item, job, dates, search, paging; plants and readers; the export', async () => {
    const job = await s.approvedMr();
    const draft = await advance([{ itemId: s.t.ink, quantity: 10 }], { remarks: 'for the Diwali rush' });
    const gone = await advance([{ itemId: s.t.paper, quantity: 200 }]);
    await s.inT((ctx) => mrs().cancel(ctx, gone.id, 'raised twice'), 'ravi');
    const part = await advance([{ itemId: s.t.paper, quantity: 500 }, { itemId: s.t.ink, quantity: 4 }], { requiredBy: inDays(9) });
    await s.inT((ctx) => mrs().submit(ctx, part.id), 'ravi');
    await s.inT(async (ctx) => mrs().review(ctx, await s.who('meena'), part.id, [{ lineId: part.lines[0].id, decision: 'approve' }, { lineId: part.lines[1].id, decision: 'reject', reason: 'ink in stock' }]), 'meena');
    const vapi = await advance([{ itemId: s.t.paper, quantity: 50 }], { plantId: s.t.vapi }, 'vapiAll');
    const L = '/admin/material-requisitions';
    const all = [job.number, draft.number, gone.number, part.number].sort();

    expect(await numbers(L, 'ravi')).toEqual(all);
    expect(await numbers(`${L}?status=draft`, 'ravi')).toEqual([draft.number]);
    expect(await numbers(`${L}?status=deleted`, 'ravi')).toEqual([gone.number]);
    expect(await numbers(`${L}?status=cancelled,draft`, 'ravi')).toEqual([draft.number, gone.number].sort());
    // Approved with a rejected line the requester has not accepted: under Rejected ("Partly rejected"), not Approved
    expect(await numbers(`${L}?status=approved`, 'ravi')).toEqual([job.number]);
    expect(await numbers(`${L}?status=rejected`, 'ravi')).toEqual([part.number]);
    expect(await numbers(`${L}?status=submitted`, 'ravi')).toEqual([]);
    expect(await numbers(`${L}?status=all`, 'ravi')).toEqual(all);
    expect(await numbers(`${L}?mrType=job`, 'ravi')).toEqual([job.number]);
    expect(await numbers(`${L}?mrType=advance&itemId=${s.t.ink}`, 'ravi')).toEqual([draft.number, part.number].sort());
    expect(await numbers(`${L}?jobDocId=${job.jobDocId}`, 'ravi')).toEqual([job.number]);
    expect(await numbers(`${L}?q=diwali`, 'ravi')).toEqual([draft.number]);
    expect(await numbers(`${L}?q=process cyan`, 'ravi')).toEqual([job.number, draft.number, part.number].sort());
    expect(await numbers(`${L}?q=${job.number}`, 'ravi')).toEqual([job.number]);
    expect(await numbers(`${L}?fromDate=${today}&toDate=${today}`, 'ravi')).toEqual(all);
    expect(await numbers(`${L}?toDate=${inDays(-1)}`, 'ravi')).toEqual([]);
    expect(await numbers(`${L}?plantId=${s.t.vapi}`, 'ravi')).toEqual([]);
    // Paging: newest first
    const first = await page(`${L}?limit=3`, 'ravi');
    expect(first.pagination).toEqual({ total: 4, page: 1, limit: 3, totalPages: 2, hasNextPage: true, hasPrevPage: false });
    expect(first.data.map((r) => r.number)).toEqual([part.number, gone.number, draft.number]);
    expect((await page(`${L}?limit=3&page=2`, 'ravi')).data.map((r) => r.number)).toEqual([job.number]);
    // The row: the job, the lines, the stage the pill shows
    const rows = (await page(L, 'ravi')).data;
    expect(rows.find((r) => r.id === job.id)).toMatchObject({ status: 'approved', stage: 'approved', mrType: 'job', jobNumber: expect.stringMatching(/^JC-/), items: 2, plantName: 'Ahmedabad', sobNumbers: [], customers: [] });
    expect(rows.find((r) => r.id === part.id)).toMatchObject({ status: 'approved', stage: 'partly_rejected', items: 2, requiredBy: inDays(9), createdOn: today });

    // Plants: each sees the MRs of the plants where it holds a reader's right; the approver and the buyer read them too
    expect(await numbers(L, 'vapiAll')).toEqual([vapi.number]);
    expect(await numbers(L, 'boss')).toEqual([...all, vapi.number].sort());
    expect(await numbers(L, 'meena')).toEqual(all);
    expect(await numbers(L, 'nita')).toEqual(all);

    // The Review queue's tabs: approved with a rejection waiting is in process; a submitted one nothing decided on is pending
    const waiting = await advance([{ itemId: s.t.ink, quantity: 3 }]);
    await s.inT((ctx) => mrs().submit(ctx, waiting.id), 'ravi');
    expect(await numbers(`${L}?reviewStatus=pending`, 'meena')).toEqual([waiting.number]);
    expect(await numbers(`${L}?status=submitted`, 'meena')).toEqual([waiting.number]);
    expect(await numbers(`${L}?reviewStatus=in_process`, 'meena')).toEqual([part.number]);
    expect(await numbers(`${L}?reviewStatus=approved`, 'meena')).toEqual([job.number]);
    expect(await numbers(`${L}?reviewStatus=rejected,ended`, 'meena')).toEqual([]);
    // A draft cancelled before it was submitted never came to review
    expect(await numbers(`${L}?reviewStatus=all`, 'meena')).toEqual([job.number, part.number, waiting.number].sort());
    expect(await refused(`${L}?reviewStatus=later`, 'meena')).toEqual([422, 'The review tab is pending, in_process, approved, rejected, ended, all ("later")']);

    // The counts of its buttons and of the Review queue's tabs: as the list gives each (owner decision 2026-10-31)
    const mrCounts = await expectCountsMatchList(http, L, as('ravi'), LIST_TABS.mr, { reviewTabs: ['pending', 'in_process', 'approved', 'rejected', 'ended'] });
    expect(mrCounts).toEqual({
      total: 5, byStatus: { draft: 1, submitted: 1, approved: 1, fulfilled: 0, rejected: 1, closed: 0, cancelled: 1 }, views: {},
      reviewTabs: { total: 3, byTab: { pending: 1, in_process: 1, approved: 1, rejected: 0, ended: 0 } },
    });
    // With the list's filters, and each plant's readers their own; a status asked is not a filter of the counts
    await expectCountsMatchList(http, `${L}?mrType=advance&q=a`, as('ravi'), LIST_TABS.mr, { reviewTabs: ['pending', 'in_process', 'approved', 'rejected', 'ended'] });
    await expectCountsMatchList(http, `${L}?reviewStatus=pending,in_process&status=rejected`, as('meena'), LIST_TABS.mr, { reviewTabs: ['pending', 'in_process', 'approved', 'rejected', 'ended'] });
    // (the buttons' counts leave the status asked out; the Review queue's tabs keep it, as its own filter there: no draft is in review)
    const draftAsked = (await http().get(`${L}/counts?status=draft`).set(as('ravi'))).body.data;
    expect([draftAsked.total, draftAsked.byStatus, draftAsked.reviewTabs.total]).toEqual([mrCounts.total, mrCounts.byStatus, 0]);
    expect((await http().get(`${L}/counts`).set(as('vapiAll'))).body.data).toMatchObject({ total: 1, byStatus: { draft: 1 }, reviewTabs: { total: 0 } });
    await expectCountsMatchList(http, L, as('boss'), LIST_TABS.mr, { reviewTabs: ['pending', 'in_process', 'approved', 'rejected', 'ended'] });

    // The export: the list's rows for the same query
    const out = await expectExportMatchesList(http, L, as('ravi'), 'materialRequisition');
    expect(out.cells.find((c) => c[0] === part.number)).toEqual([part.number, null, null, null, null, 2, 'Normal', 'Partly Rejected', new Date(`${inDays(9)}T00:00:00Z`)]);
    await expectExportMatchesList(http, `${L}?status=draft,cancelled&q=a`, as('ravi'), 'materialRequisition');
    await expectExportMatchesList(http, L, as('boss'), 'materialRequisition');
  });
});

describe('the MR\'s requesting department and urgency (owner decision 2026-10-31, as the current app)', () => {
  test('set on create and edit (the current screens\' names too), returned, in the change history; the list filters on them and shows them; the export\'s columns', async () => {
    const dept = async (name: string, status = 1) => (await owner.query(`insert into departments (tenant_id, name, status) values ($1, $2, $3) returning id`, [s.t.tenantId, name, status])).rows[0].id as string;
    const printing = await dept('Printing');
    const stores = await dept('Stores');
    const oldPress = await dept('Old Press', 0);
    // None given: no department, normal
    const plain = await advance([{ itemId: s.t.ink, quantity: 2 }]);
    expect(plain).toMatchObject({ departmentId: null, departmentName: null, urgency: 'normal' });
    const urgent = await advance([{ itemId: s.t.paper, quantity: 100 }], { departmentId: printing, urgency: 'critical' });
    expect(urgent).toMatchObject({ departmentId: printing, departmentName: 'Printing', urgency: 'critical' });
    // Over HTTP with the current screens' names (department, urgencyLevel)
    const L = '/admin/material-requisitions';
    const screen = await http().post(L).set(as('ravi')).send({ mrType: 'advance', plantId: s.t.ahd, purposeCategory: 'safety_stock', department: stores, urgencyLevel: 'High', lines: [{ itemId: s.t.ink, quantity: 1 }] });
    expect([screen.status, screen.body.data.departmentName, screen.body.data.urgency]).toEqual([201, 'Stores', 'high']);
    expect((await http().get(`${L}/${screen.body.data.id}`).set(as('ravi'))).body.data).toMatchObject({ departmentId: stores, departmentName: 'Stores', urgency: 'high' });
    // Refused: an urgency not on the list, an inactive, unknown or malformed department
    expect(await refusal(advance([{ itemId: s.t.ink, quantity: 1 }], { urgency: 'urgent' }))).toBe('The urgency is one of: normal, high, critical');
    expect(await refusal(advance([{ itemId: s.t.ink, quantity: 1 }], { departmentId: oldPress }))).toBe('Old Press is an inactive department');
    expect(await refusal(advance([{ itemId: s.t.ink, quantity: 1 }], { departmentId: randomUUID() }))).toBe('Department not found');
    expect(await refusal(advance([{ itemId: s.t.ink, quantity: 1 }], { departmentId: 'printing' }))).toBe('Not a valid department id: printing');

    // Edited on the draft, both in its change history (the department by its name)
    const edited = await http().patch(`${L}/${plain.id}`).set(as('ravi')).send({ departmentId: stores, urgency: 'high' });
    expect([edited.status, edited.body.data.departmentName, edited.body.data.urgency]).toEqual([200, 'Stores', 'high']);
    const history = (await owner.query(`select changes from change_log where doc_id = $1 and action = 'update' order by seq`, [plain.id])).rows.flatMap((r) => r.changes);
    expect(history).toEqual([{ field: 'department', from: null, to: 'Stores' }, { field: 'urgency', from: 'normal', to: 'high' }]);
    // A department made inactive since stays on an MR edited with it; it may be taken off (none)
    await owner.query(`update departments set status = 0 where id = $1`, [printing]);
    expect((await http().patch(`${L}/${urgent.id}`).set(as('ravi')).send({ remarks: 'needed soon', departmentId: printing })).body.data).toMatchObject({ departmentName: 'Printing', remarks: 'needed soon', urgency: 'critical' });
    expect((await http().patch(`${L}/${urgent.id}`).set(as('ravi')).send({ departmentId: null })).body.data).toMatchObject({ departmentId: null, departmentName: null, urgency: 'critical' });
    expect((await http().patch(`${L}/${urgent.id}`).set(as('ravi')).send({ departmentId: printing })).body.message).toBe('Printing is an inactive department');

    // The list: by department and urgency (one or several), each row with them
    expect(await numbers(`${L}?departmentId=${stores}`, 'ravi')).toEqual([plain.number, screen.body.data.number].sort());
    expect(await numbers(`${L}?urgency=high,critical`, 'ravi')).toEqual([plain.number, urgent.number, screen.body.data.number].sort());
    expect(await numbers(`${L}?urgency=normal`, 'ravi')).toEqual([]);
    expect(await numbers(`${L}?urgency=critical&departmentId=${stores}`, 'ravi')).toEqual([]);
    expect(await refused(`${L}?urgency=urgent`, 'ravi')).toEqual([422, 'The urgency is normal, high, critical ("urgent")']);
    expect((await page(`${L}?departmentId=${stores}`, 'ravi')).data.find((r) => r.id === plain.id)).toMatchObject({ departmentId: stores, departmentName: 'Stores', urgency: 'high', urgencyLabel: 'High' });
    // The export: the current list screen's Department and Urgency columns
    const out = await expectExportMatchesList(http, `${L}?urgency=high`, as('ravi'), 'materialRequisition');
    expect(out.cells.find((c) => c[0] === plain.number)).toEqual([plain.number, null, null, 'Stores', null, 1, 'High', 'Draft', null]);
  });
});

describe('RFQs, quotation reviews and POs', () => {
  test('their lists: the buttons\' words (awaiting quotes, quotes in, supplier selected, on hold, overdue …), supplier, item, MR, RFQ, search; plants; the exports', async () => {
    const rfqs = app.get(RfqService);
    const reviews = app.get(QuotationReviewService);
    const a = await s.sentPo('local');
    const m = await s.sentPo('mumbai', { send: false });
    const b = await s.sentRfq();
    const [paperB, inkB] = b.rfq.lines;
    for (const supplierId of [s.t.local, s.t.mumbai]) await s.quote(b.rfq.id, { supplierId, validUntil: inDays(10), lines: [{ rfqLineId: paperB.id, rate: 9, gstPercent: 12 }, { rfqLineId: inkB.id, rate: 790, gstPercent: 18 }] });
    const c = await s.sentRfq();
    const rfqA = (await s.inT((ctx) => app.get(PoService).get(ctx, a.po.id))).rfqId as string;
    const R = '/admin/rfqs';
    const rfqNo = async (id: string) => (await s.inT((ctx) => rfqs.get(ctx, id))).number as string;
    const [nA, nM, nB, nC] = [await rfqNo(rfqA), await rfqNo((await s.inT((ctx) => app.get(PoService).get(ctx, m.po.id))).rfqId as string), b.rfq.number as string, c.rfq.number as string];

    expect(await numbers(R, 'nita')).toEqual([nA, nM, nB, nC].sort());
    expect(await numbers(`${R}?status=awaiting`, 'nita')).toEqual([nC]);
    expect(await numbers(`${R}?status=quotes_in`, 'nita')).toEqual([nB]);
    expect(await numbers(`${R}?status=partially_received,all_received`, 'nita')).toEqual([nB, nC].sort());
    expect(await numbers(`${R}?status=closed`, 'nita')).toEqual([nA, nM].sort());
    expect(await numbers(`${R}?mrId=${a.mr.id}`, 'nita')).toEqual([nA]);
    expect(await numbers(`${R}?itemType=ink&supplierId=${s.t.mumbai}`, 'nita')).toEqual([nA, nM, nB, nC].sort());
    expect(await numbers(`${R}?q=${a.mr.number}`, 'nita')).toEqual([nA]);
    expect(await numbers(`${R}?q=shree paper`, 'nita')).toEqual([nA, nM, nB, nC].sort());
    await s.inT((ctx) => rfqs.cancel(ctx, c.rfq.id, 'bought from stock instead'), 'nita');
    expect(await numbers(`${R}?status=cancelled`, 'nita')).toEqual([nC]);
    const rfqRows = (await page(R, 'nita')).data;
    expect(rfqRows.find((r) => r.number === nB)).toMatchObject({ status: 'sent', mrNumbers: [b.mr.number], items: 2, suppliers: 2, quotes: 2, itemTypes: ['ink', 'paper'], itemTypeLabels: ['Ink & chemical', 'Paper'], quoteDeadline: inDays(5) });
    expect(rfqRows.find((r) => r.number === nA)).toMatchObject({ status: 'closed', reviewNumber: expect.stringMatching(/^CS-/) });
    expect(await numbers(R, 'vapiAll')).toEqual([]);
    await expectExportMatchesList(http, R, as('nita'), 'rfq');
    await expectExportMatchesList(http, `${R}?status=closed,cancelled`, as('boss'), 'rfq');
    // The RFQ's words in its export: a sent one as its quotes stand (both quoted: All Received), closed: PO Generated
    const rfqCells = (await expectExportMatchesList(http, R, as('nita'), 'rfq')).cells;
    expect(Object.fromEntries(rfqCells.map((c) => [c[0], c[7]]))).toEqual({ [nA]: 'PO Generated', [nM]: 'PO Generated', [nB]: 'All Received', [nC]: 'Cancelled' });
    expect(await expectCountsMatchList(http, R, as('nita'), LIST_TABS.rfq)).toEqual({ total: 4, byStatus: { draft: 0, awaiting: 0, quotes_in: 1, sent_for_review: 0, closed: 2, cancelled: 1 }, views: {} });
    await expectCountsMatchList(http, `${R}?supplierId=${s.t.mumbai}&itemType=paper`, as('boss'), LIST_TABS.rfq);

    // Quotation reviews: pending review, then supplier selected once a line is chosen
    const qB = await s.inT(async (ctx) => reviews.sendRfqForReview(ctx, b.rfq.id, await s.who('nita')), 'nita');
    const Q = '/admin/quotation-reviews';
    const csNumbers = (await page(Q, 'kavya')).data;
    const csOf = (rfqNumber: string) => csNumbers.find((r) => r.rfqNumber === rfqNumber)?.number as string;
    expect(csNumbers.map((r) => r.rfqNumber).sort()).toEqual([nA, nM, nB].sort());
    expect(await numbers(`${Q}?status=pending_review`, 'kavya')).toEqual([qB.number]);
    expect(await numbers(`${Q}?status=sent_for_po`, 'kavya')).toEqual([csOf(nA), csOf(nM)].sort());
    await s.inT(async (ctx) => reviews.award(ctx, await s.who('kavya'), qB.id, paperB.id, [{ supplierId: s.t.local }]), 'kavya');
    expect(await numbers(`${Q}?status=selected`, 'kavya')).toEqual([qB.number]);
    expect(await numbers(`${Q}?status=pending_review`, 'kavya')).toEqual([]);
    expect(await numbers(`${Q}?supplierId=${s.t.mumbai}`, 'kavya')).toEqual([csOf(nM)]);
    expect(await numbers(`${Q}?rfqId=${rfqA}`, 'kavya')).toEqual([csOf(nA)]);
    expect(await numbers(`${Q}?q=${b.mr.number}`, 'kavya')).toEqual([qB.number]);
    expect(await numbers(`${Q}?status=returned`, 'kavya')).toEqual([]);
    const qRows = (await page(Q, 'kavya')).data;
    expect(qRows.find((r) => r.number === csOf(nA))).toMatchObject({ status: 'sent_for_po', stage: 'sent_for_po', mrNumbers: [a.mr.number], suppliers: 1, selectedSuppliers: ['Gujarat Board House'], poNumbers: [a.po.number] });
    expect(qRows.find((r) => r.number === csOf(nM))).toMatchObject({ poNumbers: ['Draft PO'], selectedSuppliers: ['Shree Paper Mart'] });
    expect(qRows.find((r) => r.number === qB.number)).toMatchObject({ status: 'pending', stage: 'supplier_selected', suppliers: 2, lowestTotal: expect.any(Number), sentByName: 'nita' });
    expect(await numbers(Q, 'vapiAll')).toEqual([]);
    expect(await numbers(Q, 'nita')).toEqual([csOf(nA), csOf(nM), qB.number].sort());
    await expectExportMatchesList(http, Q, as('kavya'), 'quotationReview');
    expect(await expectCountsMatchList(http, Q, as('kavya'), LIST_TABS.quotationReview)).toEqual({ total: 3, byStatus: { pending_review: 0, selected: 1, sent_for_po: 2, returned: 0, cancelled: 0 }, views: {} });
    expect((await http().get(`${Q}/counts`).set(as('vapiAll'))).body.data.total).toBe(0);

    // POs: a draft has no number yet (Draft PO); on hold is only under On hold; overdue: the delivery date passed, goods still due
    const P = '/admin/purchase-orders';
    expect(await numbers(P, 'nita')).toEqual([a.po.number, 'Draft PO'].sort());
    expect(await numbers(`${P}?status=draft`, 'nita')).toEqual(['Draft PO']);
    expect(await numbers(`${P}?status=sent`, 'nita')).toEqual([a.po.number]);
    expect(await numbers(`${P}?supplierId=${s.t.mumbai}`, 'nita')).toEqual(['Draft PO']);
    expect(await numbers(`${P}?mrId=${a.mr.id}&itemId=${s.t.ink}`, 'nita')).toEqual([a.po.number]);
    expect(await numbers(`${P}?rfqId=${rfqA}`, 'nita')).toEqual([a.po.number]);
    expect(await numbers(`${P}?q=shree`, 'nita')).toEqual(['Draft PO']);
    expect(await numbers(`${P}?q=${a.mr.number}`, 'nita')).toEqual([a.po.number]);
    expect(await numbers(`${P}?overdue=true`, 'nita')).toEqual([]);
    await owner.query('update purchase_orders set delivery_date = $2 where id = $1', [a.po.id, inDays(-2)]);
    // Its lines too: each is due on its own date (report 2026-12-01 item 18)
    await owner.query('update po_lines set delivery_date = $2 where po_id = $1', [a.po.id, inDays(-2)]);
    expect(await numbers(`${P}?overdue=true`, 'nita')).toEqual([a.po.number]);
    expect(await numbers(`${P}?status=overdue`, 'nita')).toEqual([a.po.number]);
    await s.inT((ctx) => app.get(PoService).hold(ctx, a.po.id, 'client payment pending'), 'nita');
    expect(await numbers(`${P}?status=on_hold`, 'nita')).toEqual([a.po.number]);
    expect(await numbers(`${P}?status=sent`, 'nita')).toEqual([]);
    expect(await numbers(`${P}?onHold=false`, 'nita')).toEqual(['Draft PO']);
    expect(await numbers(`${P}?status=received,cancelled`, 'nita')).toEqual([]);
    const poRows = (await page(P, 'nita')).data;
    expect(poRows.find((r) => r.id === a.po.id)).toMatchObject({
      label: a.po.number, status: 'sent', stage: 'on_hold', onHold: true, overdue: true, supplierName: 'Gujarat Board House', supplierGstin: expect.stringMatching(/^24AABCG1234B1Z/),
      mrNumbers: [a.mr.number], rfqNumber: nA, rfqOrSource: nA, items: 2, totalAmount: a.po.totalAmount, deliveryDate: inDays(-2),
    });
    expect(poRows.find((r) => r.id === m.po.id)).toMatchObject({ number: null, label: 'Draft PO', status: 'draft', stage: 'draft', supplierName: 'Shree Paper Mart', items: 1 });
    expect(await numbers(P, 'vapiAll')).toEqual([]);
    expect(await numbers(P, 'kavya')).toEqual([a.po.number, 'Draft PO'].sort());
    await expectExportMatchesList(http, P, as('nita'), 'purchaseOrder');
    await expectExportMatchesList(http, `${P}?status=on_hold,draft`, as('boss'), 'purchaseOrder');
    // The PO's words in its export: on hold, as its pill; a draft Draft
    const poCells = (await expectExportMatchesList(http, P, as('nita'), 'purchaseOrder')).cells;
    expect(Object.fromEntries(poCells.map((c) => [c[0], c[7]]))).toEqual({ [a.po.number as string]: 'On Hold', 'Draft PO': 'Draft' });
    // The counts: on hold apart from sent, overdue across them (not in the sum)
    expect(await expectCountsMatchList(http, P, as('nita'), LIST_TABS.po)).toEqual({
      total: 2, byStatus: { draft: 1, sent: 0, partly_received: 0, on_hold: 1, received: 0, cancelled: 0 }, views: { overdue: 1 },
    });
    await expectCountsMatchList(http, `${P}?supplierId=${s.t.local}&onHold=true`, as('boss'), LIST_TABS.po);
    await s.inT((ctx) => app.get(PoService).resume(ctx, a.po.id, 'paid'), 'nita');
    expect((await expectCountsMatchList(http, P, as('nita'), LIST_TABS.po)).byStatus).toMatchObject({ sent: 1, on_hold: 0 });
    expect((await expectExportMatchesList(http, `${P}?status=sent`, as('nita'), 'purchaseOrder')).cells.map((c) => c[7])).toEqual(['Sent to Vendor']);
  });
});

describe('GRNs, purchase returns and debit notes', () => {
  test('their lists: GRN and Quality Check words (sent to QC, posted, retest …), in QC, supplier, PO, item, receipt dates; return and debit note words; plants; the exports', async () => {
    const grns = app.get(GrnService);
    const returns = app.get(PurchaseReturnService);
    const a = await s.sentPo('local');
    const m = await s.sentPo('mumbai');
    const made = await s.inT(async (ctx) => grns.create(ctx, { poId: a.po.id, storageLocationId: s.t.store, challanNo: 'CH-7781', lines: a.po.lines.map((l) => ({ poLineId: l.id, quantity: l.quantity })) }, await s.who('sunil')), 'sunil');
    await s.inT(async (ctx) => grns.sendToQc(ctx, made.id, await s.who('sunil')), 'sunil');
    const done = await s.inT(async (ctx) => grns.recordQc(ctx, await s.who('qadir'), made.id, { lines: [{ lineId: made.lines[0].id, rejected: 300, reason: 'gsm_not_matching' }, { lineId: made.lines[1].id, accepted: 5 }] }), 'qadir');
    const draft = await s.inT(async (ctx) => grns.create(ctx, { poId: m.po.id, storageLocationId: s.t.store, lines: [{ poLineId: m.po.lines[0].id, quantity: 2 }] }, await s.who('sunil')), 'sunil');
    // Received the day before (an earlier challan)
    await owner.query('update grns set receipt_date = $2 where id = $1', [draft.id, inDays(-1)]);
    const gone = await s.inT(async (ctx) => grns.create(ctx, { poId: m.po.id, storageLocationId: s.t.store, lines: [{ poLineId: m.po.lines[0].id, quantity: 1 }] }, await s.who('sunil')), 'sunil');
    await s.inT(async (ctx) => grns.cancel(ctx, gone.id, 'wrong challan', await s.who('sunil')), 'sunil');
    const G = '/admin/grns';
    const all = [made.number, draft.number, gone.number].sort();

    expect(await numbers(G, 'sunil')).toEqual(all);
    expect(await numbers(`${G}?status=posted`, 'sunil')).toEqual([made.number]);
    // QC passed / failed: a QC recorded and not posted yet (S5b); this one was posted at its QC
    expect(await numbers(`${G}?status=qc_passed,qc_failed`, 'sunil')).toEqual([]);
    expect(await numbers(`${G}?status=sent_to_qc`, 'sunil')).toEqual([]);
    expect(await numbers(`${G}?status=draft`, 'sunil')).toEqual([draft.number]);
    expect(await numbers(`${G}?status=deleted`, 'sunil')).toEqual([gone.number]);
    // The Quality Check list: only GRNs that reached QC; its Not posted is empty (QC posts at once)
    expect(await numbers(`${G}?inQc=true`, 'sunil')).toEqual([made.number]);
    expect(await numbers(`${G}?inQc=true&status=cancelled`, 'sunil')).toEqual([]);
    expect(await numbers(`${G}?status=ready`, 'sunil')).toEqual([]);
    expect(await numbers(`${G}?supplierId=${s.t.mumbai}`, 'sunil')).toEqual([draft.number, gone.number].sort());
    expect(await numbers(`${G}?poId=${a.po.id}&itemId=${s.t.ink}`, 'sunil')).toEqual([made.number]);
    expect(await numbers(`${G}?toDate=${inDays(-1)}`, 'sunil')).toEqual([draft.number]);
    expect(await numbers(`${G}?q=ch-7781`, 'sunil')).toEqual([made.number]);
    expect(await numbers(`${G}?q=${m.po.number}`, 'sunil')).toEqual([draft.number, gone.number].sort());
    expect(await numbers(`${G}?storageLocationId=${s.t.store}&plantId=${s.t.ahd}`, 'sunil')).toEqual(all);
    const grnRows = (await page(G, 'sunil')).data;
    expect(grnRows.find((r) => r.id === made.id)).toMatchObject({ status: 'qc_done', poNumber: a.po.number, supplierName: 'Gujarat Board House', items: 2, receiptDate: today, storageLocationName: 'Main store', returnNumber: expect.stringMatching(/^PR-/), retestPending: false, challanNo: 'CH-7781' });
    // Newest receipt first, then the newest made
    expect(grnRows.map((r) => r.number)).toEqual([gone.number, made.number, draft.number]);
    expect(await numbers(G, 'vapiAll')).toEqual([]);
    expect(await numbers(G, 'mohan')).toEqual(all);
    await expectExportMatchesList(http, G, as('sunil'), 'grn');
    expect(await expectCountsMatchList(http, G, as('sunil'), LIST_TABS.grn)).toEqual({ total: 3, byStatus: { draft: 1, sent_to_qc: 0, qc_passed: 0, qc_failed: 0, qc_done: 1, cancelled: 1 }, views: { retest: 0, ready: 0 } });
    // The Quality Check list's (inQc=true): only GRNs that reached QC
    expect(await expectCountsMatchList(http, `${G}?inQc=true`, as('sunil'), LIST_TABS.grn)).toEqual({ total: 1, byStatus: { draft: 0, sent_to_qc: 0, qc_passed: 0, qc_failed: 0, qc_done: 1, cancelled: 0 }, views: { retest: 0, ready: 0 } });

    // The purchase return the QC made: not sent → sent → the supplier's debit note; retest while one is waiting
    const R = '/admin/purchase-returns';
    const prId = done.purchaseReturnId as string;
    const pr = await s.inT((ctx) => returns.get(ctx, prId));
    expect(await numbers(`${R}?status=not_sent`, 'mohan')).toEqual([pr.number]);
    await s.inT(async (ctx) => returns.review(ctx, await s.who('mohan'), prId, { note: 'ask the lab', lines: [{ lineId: pr.lines[0].id, retest: 100 }] }), 'mohan');
    expect(await numbers(`${G}?status=retest`, 'sunil')).toEqual([made.number]);
    expect((await expectCountsMatchList(http, `${G}?inQc=true`, as('sunil'), LIST_TABS.grn)).views).toEqual({ retest: 1, ready: 0 });
    await s.inT(async (ctx) => returns.retestResult(ctx, await s.who('qadir'), prId, { lines: [{ lineId: pr.lines[0].id, failed: 100 }], note: 'gsm low' }), 'qadir');
    expect(await numbers(`${G}?status=retest`, 'sunil')).toEqual([]);
    await s.inT(async (ctx) => returns.send(ctx, await s.who('mohan'), prId, { via: 'manual' }), 'mohan');
    expect(await numbers(`${R}?status=sent`, 'mohan')).toEqual([pr.number]);
    expect(await numbers(`${R}?status=not_sent`, 'mohan')).toEqual([]);
    await s.inT(async (ctx) => returns.decide(ctx, await s.who('mohan'), prId, { decision: 'debit_note' }), 'mohan');
    expect(await numbers(`${R}?status=debit_note`, 'mohan')).toEqual([pr.number]);
    expect(await numbers(`${R}?decision=debit_note&supplierId=${s.t.local}&grnId=${made.id}&poId=${a.po.id}&itemId=${s.t.paper}`, 'mohan')).toEqual([pr.number]);
    expect(await numbers(`${R}?decision=replacement`, 'mohan')).toEqual([]);
    expect(await numbers(`${R}?status=cancelled`, 'mohan')).toEqual([]);
    expect(await numbers(`${R}?q=${made.number}`, 'mohan')).toEqual([pr.number]);
    expect(await numbers(`${R}?fromDate=${inDays(1)}`, 'mohan')).toEqual([]);
    const prRow = (await page(R, 'mohan')).data[0];
    expect(prRow).toMatchObject({ number: pr.number, status: 'debit_note_raised', grnNumber: made.number, poNumber: a.po.number, supplierName: 'Gujarat Board House', rejected: 300, decision: 'debit_note', debitNoteNumber: expect.stringMatching(/^DN-/), createdOn: today });
    expect(await numbers(R, 'vapiAll')).toEqual([]);
    expect(await refused(R, 'nita')).toEqual([403, 'You do not have the right to do this (purchaseReturn_read)']);
    await expectExportMatchesList(http, R, as('mohan'), 'purchaseReturn');
    expect((await expectExportMatchesList(http, R, as('mohan'), 'purchaseReturn')).cells[0].slice(6)).toEqual(['Debit Note', new Date(`${today}T00:00:00Z`), 'Debit Note Raised']);
    expect(await expectCountsMatchList(http, R, as('mohan'), LIST_TABS.purchaseReturn)).toEqual({ total: 1, byStatus: { not_sent: 0, sent: 0, replacement: 0, debit_note: 1, closed: 0, cancelled: 0 }, views: {} });
    expect(await refused(`${R}/counts`, 'nita')).toEqual([403, 'You do not have the right to do this (purchaseReturn_read)']);

    // The debit note: unsettled until settled
    const D = '/admin/debit-notes';
    const dnNumber = prRow.debitNoteNumber as string;
    expect(await numbers(`${D}?status=unsettled`, 'mohan')).toEqual([dnNumber]);
    expect(await numbers(`${D}?status=settled`, 'mohan')).toEqual([]);
    expect(await numbers(`${D}?returnId=${prId}&supplierId=${s.t.local}&poId=${a.po.id}`, 'mohan')).toEqual([dnNumber]);
    expect(await numbers(`${D}?q=${pr.number}`, 'mohan')).toEqual([dnNumber]);
    const dnId = (await page(D, 'mohan')).data[0].id as string;
    await s.inT(async (ctx) => returns.settleDebitNote(ctx, await s.who('mohan'), dnId, { reference: 'CN/2026/118' }), 'mohan');
    expect(await numbers(`${D}?status=settled&q=cn/2026`, 'mohan')).toEqual([dnNumber]);
    expect((await page(D, 'mohan')).data[0]).toMatchObject({ status: 'settled', returnNumber: pr.number, poNumber: a.po.number, supplierName: 'Gujarat Board House', settlementReference: 'CN/2026/118' });
    const dn = (await page(D, 'mohan')).data[0];
    expect(dn.settledAmount).toBe(dn.totalAmount);
    expect(await numbers(D, 'vapiAll')).toEqual([]);
    await expectExportMatchesList(http, D, as('mohan'), 'debitNote');
    await expectExportMatchesList(http, `${D}?status=unsettled`, as('boss'), 'debitNote');
    expect(await expectCountsMatchList(http, D, as('mohan'), LIST_TABS.debitNote)).toEqual({ total: 1, byStatus: { unsettled: 0, disputed: 0, settled: 1, cancelled: 0 }, views: {} });
    expect((await expectExportMatchesList(http, D, as('mohan'), 'debitNote')).cells[0][6]).toBe('Settled');
  });
});

describe('stock adjustments and counts', () => {
  test('their lists: status, type, reason, item, location, count, posting / count dates, search; plants; the exports', async () => {
    const adjustments = app.get(StockAdjustmentService);
    const counts = app.get(StockCountService);
    await s.inT((ctx) => app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: s.t.paper, storageLocationId: s.t.store, batch: 'OPEN-P1', quantity: 2500, rate: 4 }] }));
    const adj = (input: AdjustmentInput, by = 'store') => s.inT(async (ctx) => adjustments.create(ctx, { plantId: s.t.ahd, reasonCode: 'damaged', ...input }, await s.who(by)), by);
    const found = await adj({ adjustmentType: 'opening', reasonCode: 'found', reasonText: 'behind the cutter', postingDate: inDays(-1), lines: [{ itemId: s.t.ink, storageLocationId: s.t.store, batch: 'C-1', quantity: 2, rate: 450 }] });
    const torn = await adj({ adjustmentType: 'correction', lines: [{ itemId: s.t.paper, storageLocationId: s.t.store, batch: 'OPEN-P1', quantity: -100 }] });
    await s.inT(async (ctx) => adjustments.submit(ctx, torn.id, await s.who('store')), 'store');
    const gone = await adj({ adjustmentType: 'correction', lines: [{ itemId: s.t.paper, storageLocationId: s.t.store, batch: 'OPEN-P1', quantity: -5 }] });
    await s.inT(async (ctx) => adjustments.cancel(ctx, gone.id, 'made by mistake', await s.who('store')), 'store');
    const vapi = await adj({ plantId: s.t.vapi, adjustmentType: 'correction', reasonCode: 'found', lines: [{ itemId: s.t.ink, storageLocationId: vapiStore, quantity: 1, rate: 400 }] }, 'vapiAll');
    const A = '/admin/stock-adjustments';
    const all = [found.number, torn.number, gone.number].sort();

    expect(await numbers(A, 'store')).toEqual(all);
    expect(await numbers(`${A}?status=pending_approval`, 'store')).toEqual([torn.number]);
    expect(await numbers(`${A}?status=draft,deleted`, 'store')).toEqual([found.number, gone.number].sort());
    expect(await numbers(`${A}?adjustmentType=opening`, 'store')).toEqual([found.number]);
    expect(await numbers(`${A}?reasonCode=damaged`, 'store')).toEqual([torn.number, gone.number].sort());
    expect(await numbers(`${A}?itemId=${s.t.paper}&storageLocationId=${s.t.store}`, 'store')).toEqual([torn.number, gone.number].sort());
    expect(await numbers(`${A}?toDate=${inDays(-1)}`, 'store')).toEqual([found.number]);
    expect(await numbers(`${A}?fromDate=${today}`, 'store')).toEqual([torn.number, gone.number].sort());
    expect(await numbers(`${A}?q=cutter`, 'store')).toEqual([found.number]);
    expect(await numbers(`${A}?q=process cyan`, 'store')).toEqual([found.number]);
    expect(await numbers(A, 'vapiAll')).toEqual([vapi.number]);
    expect(await numbers(A, 'boss')).toEqual([...all, vapi.number].sort());
    expect((await page(`${A}?status=draft`, 'store')).data[0]).toMatchObject({ number: found.number, adjustmentType: 'opening', typeLabel: 'Opening Stock', reasonCode: 'found', reasonLabel: 'Found', items: 1, postingDate: inDays(-1), countNumber: null });
    expect((await page(`${A}?limit=2&page=2`, 'store')).pagination).toEqual({ total: 3, page: 2, limit: 2, totalPages: 2, hasNextPage: false, hasPrevPage: true });
    await expectExportMatchesList(http, A, as('store'), 'stockAdjustment');
    await expectExportMatchesList(http, `${A}?adjustmentType=opening`, as('boss'), 'stockAdjustment');
    expect(await expectCountsMatchList(http, A, as('store'), LIST_TABS.stockAdjustment)).toEqual({
      total: 3, byStatus: { draft: 1, pending_approval: 1, approved: 0, rejected: 0, posted: 0, cancelled: 1 }, views: {},
    });
    expect((await expectCountsMatchList(http, A, as('boss'), LIST_TABS.stockAdjustment)).total).toBe(4);
    await expectCountsMatchList(http, `${A}?reasonCode=damaged&fromDate=${today}`, as('store'), LIST_TABS.stockAdjustment);

    const count = (input: CountInput, by = 'store') => s.inT(async (ctx) => counts.create(ctx, { plantId: s.t.ahd, ...input }, await s.who(by)), by);
    const october = await count({ title: 'October cycle count', countType: 'cycle', locationIds: [s.t.store] });
    const started = await count({ title: 'Inks', countType: 'spot', remarks: 'after the audit' });
    await s.inT(async (ctx) => counts.start(ctx, started.id, await s.who('store')), 'store');
    const dropped = await count({ title: 'Full count', countDate: inDays(-3) });
    await s.inT(async (ctx) => counts.cancel(ctx, dropped.id, 'moved to November', await s.who('store')), 'store');
    const vapiCount = await count({ plantId: s.t.vapi, title: 'Vapi count' }, 'vapiAll');
    const C = '/admin/stock-counts';
    expect(await numbers(C, 'store')).toEqual([october.number, started.number, dropped.number].sort());
    expect(await numbers(`${C}?status=in_progress`, 'store')).toEqual([started.number]);
    expect(await numbers(`${C}?status=cancelled`, 'store')).toEqual([dropped.number]);
    expect(await numbers(`${C}?status=completed`, 'store')).toEqual([]);
    expect(await numbers(`${C}?countType=cycle`, 'store')).toEqual([october.number]);
    expect(await numbers(`${C}?toDate=${inDays(-1)}`, 'store')).toEqual([dropped.number]);
    expect(await numbers(`${C}?q=october`, 'store')).toEqual([october.number]);
    expect(await numbers(`${C}?q=after the audit`, 'store')).toEqual([started.number]);
    expect(await numbers(C, 'vapiAll')).toEqual([vapiCount.number]);
    expect((await page(`${C}?status=in_progress`, 'store')).data[0]).toMatchObject({ title: 'Inks', countType: 'spot', typeLabel: 'Spot check', lines: 1, counted: 0, adjustmentNumber: null, countDate: today });
    await expectExportMatchesList(http, C, as('store'), 'stockCount');
    await expectExportMatchesList(http, C, as('boss'), 'stockCount');
    expect(await expectCountsMatchList(http, C, as('store'), LIST_TABS.stockCount)).toEqual({ total: 3, byStatus: { draft: 1, in_progress: 1, pending_review: 0, completed: 0, cancelled: 1 }, views: {} });
    expect((await expectCountsMatchList(http, C, as('vapiAll'), LIST_TABS.stockCount)).total).toBe(1);
  });
});
