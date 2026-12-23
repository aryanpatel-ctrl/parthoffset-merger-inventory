/**
 * Stock like ERPNext (package P4): Stock Settings' back-dated and frozen rules in the ledger, Stock Reconciliation's
 * qty and valuation rate (a value-only correction) and its Opening Stock purpose, Stock Entry (Material Receipt, Material
 * Issue, Repack with its value carried over) with its approval, and Stock Entry Type's standard types.
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { AccessService } from '../src/core/authz/access.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { localToday } from '../src/common/local-dates';
import { AdjustmentInput, StockAdjustmentService } from '../src/modules/stock/stock-adjustment.service';
import { StockEntryInput, StockEntryService } from '../src/modules/stock/stock-entry.service';
import { StockEntryTypesService } from '../src/modules/stock/stock-entry-types.service';
import { FROZEN_UPTO, PostingInput, StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { StockTransferService } from '../src/modules/stock/stock-transfer.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { OrgService } from '../src/core/org/org.service';
import { buyingSetup, inDays, refusal, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';
import { legacyId } from '../src/compat/compat-ids';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
let reel: string;
let sheet: string;
let leftover: string;
let floor: string;

const ROLES: Record<string, string[]> = {
  // A store keeper who may not back-date; one who may (ERPNext: Role Allowed to Create/Edit Back-dated Transactions)
  asha: ['stockAdjustment_create', 'stockAdjustment_update', 'stockAdjustment_read', 'stockAdjustment_post', 'stockEntry_create', 'stockEntry_update', 'stockEntry_read', 'stockEntry_post', 'stock_read'],
  bina: ['stockAdjustment_create', 'stockAdjustment_update', 'stockAdjustment_read', 'stockAdjustment_post', 'stockEntry_create', 'stockEntry_update', 'stockEntry_read', 'stockEntry_post', 'stock_read', 'stock_backdate'],
  // Edits frozen stock (ERPNext: Role allowed to edit frozen stock)
  farid: ['stockAdjustment_create', 'stockAdjustment_update', 'stockAdjustment_read', 'stockAdjustment_post', 'stock_backdate', 'stock_frozen_edit'],
  vikram: ['stockAdjustment_approve', 'stockAdjustment_read', 'stockEntry_approve', 'stockEntry_read'],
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
  for (const [name, perms] of Object.entries(ROLES)) {
    const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [s.t.tenantId, `${name} role`, perms])).rows;
    const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [s.t.tenantId, name, hash])).rows;
    await s.inT((ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId: s.t.ahd }));
    s.t.users[name] = { id, token: (await http().post('/admin/auth/login').send({ userName: name, password: 'pw' })).body.accessToken };
  }
  const items = app.get(ItemsService);
  ({ reel, sheet, leftover, floor } = await s.inT(async (ctx) => ({
    reel: (await items.create(ctx, { itemType: 'other', name: 'Kraft reel 120 GSM', stockUom: 'Kg' })).id,
    sheet: (await items.create(ctx, { itemType: 'other', name: 'Kraft sheet 20 x 30', stockUom: 'Sheets' })).id,
    leftover: (await items.create(ctx, { itemType: 'other', name: 'Kraft strip leftover', stockUom: 'Kg' })).id,
    floor: (await app.get(OrgService).createStorageLocation(ctx, { plantId: s.t.ahd, code: 'FLOOR', name: 'Cutting floor', kind: 'production' })).id,
  })));
});

const ledger = () => app.get(StockLedgerService);
const recos = () => app.get(StockAdjustmentService);
const entries = () => app.get(StockEntryService);
/** A posting as a user (null: the platform itself) */
const post = (input: PostingInput, by: string | null = null) => s.inT((ctx) => ledger().post(ctx, input, { fromDocument: true }), by);
const opening = (itemId: string, quantity: number, rate: number, postingDate?: string, storageLocationId = s.t.store, by: string | null = null) =>
  post({ postingDate, lines: [{ movementType: 'opening', itemId, storageLocationId, quantity, rate }] }, by);
const lot = async (itemId: string, storageLocationId = s.t.store) => {
  const rows = await s.inT((ctx) => ledger().balances(ctx, { itemId }));
  const r = rows.find((x) => x.storageLocationId === storageLocationId && x.batch === '');
  return { quantity: r?.quantity ?? 0, value: r?.value ?? 0 };
};
/** A reconciliation made, submitted, approved by Vikram and posted, by `by` */
const reconciled = async (input: AdjustmentInput, by = 'bina') => {
  const r = await s.inT(async (ctx) => recos().create(ctx, { plantId: s.t.ahd, reasonCode: 'correction', ...input }, await s.who(by)), by);
  await s.inT(async (ctx) => recos().submit(ctx, r.id, await s.who(by)), by);
  await s.inT(async (ctx) => recos().decide(ctx, await s.who('vikram'), r.id, 'approve'), 'vikram');
  return s.inT(async (ctx) => recos().post(ctx, r.id, await s.who(by)), by);
};
const entered = async (input: StockEntryInput, by = 'bina') => {
  const e = await s.inT(async (ctx) => entries().create(ctx, { plantId: s.t.ahd, ...input }, await s.who(by)), by);
  await s.inT(async (ctx) => entries().submit(ctx, e.id, await s.who(by)), by);
  await s.inT(async (ctx) => entries().decide(ctx, await s.who('vikram'), e.id, 'approve'), 'vikram');
  return s.inT(async (ctx) => entries().post(ctx, e.id, await s.who(by)), by);
};

describe('Stock Settings: back-dated and frozen stock (ERPNext stock_ledger_entry validations)', () => {
  test('a posting before the item\'s last movement in that place needs stock_backdate; one after it, or today, does not', async () => {
    await opening(s.t.paper, 100, 4, inDays(-3));
    await post({ postingDate: inDays(-1), lines: [{ movementType: 'issue', itemId: s.t.paper, storageLocationId: s.t.store, quantity: 10 }] });
    const back = { postingDate: inDays(-2), lines: [{ movementType: 'issue', itemId: s.t.paper, storageLocationId: s.t.store, quantity: 5 }] };
    expect(await refusal(post(back, 'asha'))).toMatch(new RegExp(`^The last stock transaction of Art Card - 300 GSM - ITC in Main store was on ${inDays(-1)}: you are not allowed to make stock transactions for it before then \\(a back-dated transaction needs the right stock_backdate`));
    expect(await post(back, 'bina')).toMatchObject({ postingDate: inDays(-2) });
    // Not back-dated: after the last movement, or another place
    expect(await post({ postingDate: inDays(-1), lines: [{ movementType: 'issue', itemId: s.t.paper, storageLocationId: s.t.store, quantity: 1 }] }, 'asha')).toMatchObject({ postingDate: inDays(-1) });
    expect(await post({ lines: [{ movementType: 'issue', itemId: s.t.paper, storageLocationId: s.t.store, quantity: 1 }] }, 'asha')).toMatchObject({ postingDate: localToday('Asia/Kolkata') });
    // A document's back-dated posting is checked the same (a Stock Reconciliation posted by Asha)
    const r = await s.inT(async (ctx) => recos().create(ctx, { plantId: s.t.ahd, reasonCode: 'correction', postingDate: inDays(-2), lines: [{ itemId: s.t.paper, storageLocationId: s.t.store, quantity: -1 }] }, await s.who('asha')), 'asha');
    await s.inT(async (ctx) => recos().submit(ctx, r.id, await s.who('asha')), 'asha');
    await s.inT(async (ctx) => recos().decide(ctx, await s.who('vikram'), r.id, 'approve'), 'vikram');
    expect(await refusal(s.inT(async (ctx) => recos().post(ctx, r.id, await s.who('asha')), 'asha'))).toMatch(/^The last stock transaction of .* you are not allowed/);
  });

  test('Stock Frozen Up To and Freeze Stocks Older Than (Days): refused on or before the date, or that old, but for stock_frozen_edit; the forms refuse the date too', async () => {
    await opening(s.t.paper, 100, 4, inDays(-20));
    await s.inT((ctx) => app.get(SettingsService).set(ctx, FROZEN_UPTO, inDays(-10), { companyId: s.t.companyId }));
    const on = (d: string, by: string) => post({ postingDate: d, lines: [{ movementType: 'issue', itemId: s.t.paper, storageLocationId: s.t.store, quantity: 1 }] }, by);
    expect(await refusal(on(inDays(-10), 'bina'))).toBe(`Stock transactions on or before ${inDays(-10)} are frozen (Stock Frozen Up To). Only a user with the right to edit frozen stock (stock_frozen_edit) may post on ${inDays(-10)}`);
    expect(await on(inDays(-9), 'bina')).toMatchObject({ postingDate: inDays(-9) });
    expect(await on(inDays(-10), 'farid')).toMatchObject({ postingDate: inDays(-10) });
    expect(await refusal(s.inT(async (ctx) => recos().create(ctx, { plantId: s.t.ahd, reasonCode: 'correction', postingDate: inDays(-15), lines: [{ itemId: s.t.paper, storageLocationId: s.t.store, quantity: 1 }] }, await s.who('bina')), 'bina')))
      .toMatch(/^Stock transactions on or before .* are frozen/);
    await s.inT((ctx) => app.get(SettingsService).set(ctx, FROZEN_UPTO, null, { companyId: s.t.companyId }));
    // Days: 5 days old or older
    await s.inT((ctx) => app.get(SettingsService).set(ctx, 'stock.stock_frozen_upto_days', 5, { companyId: s.t.companyId }));
    expect(await refusal(on(inDays(-5), 'bina'))).toMatch(/^Stock transactions 5 days old or older are frozen/);
    expect(await on(inDays(-4), 'bina')).toMatchObject({ postingDate: inDays(-4) });
    expect(await on(inDays(-5), 'farid')).toMatchObject({ postingDate: inDays(-5) });
  });
});

describe('Stock Reconciliation (ERPNext): qty and valuation rate', () => {
  test('a line sets what the lot holds; the same qty with a new rate posts a value-only movement; a new qty and rate both', async () => {
    await opening(s.t.ink, 10, 400);
    // Same qty (10), new rate 450: only the value changes, by 500
    const valueOnly = await reconciled({ lines: [{ itemId: s.t.ink, storageLocationId: s.t.store, qty: 10, valuationRate: 450 }] });
    expect(valueOnly.materialDocument.movements.map((m) => [m.movementType, m.quantity, m.value])).toEqual([['revaluation', 0, 500]]);
    expect(valueOnly.adjustment.lines[0]).toMatchObject({ qty: 10, valuationRate: 450, quantity: 0, amountDifference: 500 });
    expect(await lot(s.t.ink)).toEqual({ quantity: 10, value: 4500 });
    // 12 at 500: 2 more at the lot's rate, then the whole lot at 500
    const both = await reconciled({ lines: [{ itemId: s.t.ink, storageLocationId: s.t.store, qty: 12, valuationRate: 500 }] });
    expect(both.materialDocument.movements.map((m) => [m.movementType, m.quantity, m.value])).toEqual([['adjustment_in', 2, 900], ['revaluation', 0, 600]]);
    expect(await lot(s.t.ink)).toEqual({ quantity: 12, value: 6000 });
    // Down to 9, rate kept
    const less = await reconciled({ lines: [{ itemId: s.t.ink, storageLocationId: s.t.store, qty: 9 }] });
    expect(less.materialDocument.movements.map((m) => [m.movementType, m.quantity, m.value])).toEqual([['adjustment_out', -3, -1500]]);
    expect(await refusal(s.inT(async (ctx) => recos().create(ctx, { plantId: s.t.ahd, reasonCode: 'correction', lines: [{ itemId: s.t.ink, storageLocationId: s.t.store, qty: 9 }] }, await s.who('bina')), 'bina')))
      .toBe('Line 1: Process Cyan in Main store already holds 9 Kg: give another qty or a new valuation rate');
    // Cancelled: the value change goes back too
    await s.inT(async (ctx) => recos().cancel(ctx, both.adjustment.id, 'rate typed wrong', await s.who('bina')), 'bina');
    // (the 2 it added leave at the lot's rate then, 500; its 600 of value goes back)
    expect(await lot(s.t.ink)).toEqual({ quantity: 7, value: 2900 });
  });

  test('purpose Opening Stock: stock in at its valuation rate as opening stock; never lowers a lot', async () => {
    const open = await reconciled({ purpose: 'opening_stock', lines: [{ itemId: s.t.ink, storageLocationId: s.t.store, qty: 8, valuationRate: 425 }] });
    expect(open.adjustment).toMatchObject({ purpose: 'opening_stock', purposeLabel: 'Opening Stock', adjustmentType: 'opening' });
    expect(open.materialDocument.movements.map((m) => [m.movementType, m.quantity, m.value])).toEqual([['opening', 8, 3400]]);
    expect(await refusal(s.inT(async (ctx) => recos().create(ctx, { plantId: s.t.ahd, reasonCode: 'correction', purpose: 'opening_stock', lines: [{ itemId: s.t.ink, storageLocationId: s.t.store, qty: 5, valuationRate: 425 }] }, await s.who('bina')), 'bina')))
      .toMatch(/^An opening stock reconciliation can only add stock/);
  });
});

describe('Stock Entry (ERPNext): Material Receipt, Material Issue, Repack', () => {
  test('a Material Receipt at its basic rate and a Material Issue at the lot\'s rate, through approval; each row with its source line', async () => {
    const receipt = await entered({ purpose: 'material_receipt', toStorageLocationId: s.t.store, items: [{ itemId: s.t.ink, qty: 4, basicRate: 300 }] });
    expect(receipt.entry).toMatchObject({ status: 'submitted', purposeLabel: 'Material Receipt', stockEntryTypeName: 'Material Receipt', totalIncomingValue: 1200 });
    expect(receipt.materialDocument.movements).toMatchObject([{ movementType: 'material_receipt', quantity: 4, value: 1200, sourceDocType: 'STE', sourceLineId: receipt.entry.items[0].id }]);
    const issue = await entered({ purpose: 'material_issue', fromStorageLocationId: s.t.store, reasonCode: 'damaged', items: [{ itemId: s.t.ink, qty: 1 }] });
    expect(issue.materialDocument.movements).toMatchObject([{ movementType: 'material_issue', quantity: -1, value: -300 }]);
    expect(issue.entry).toMatchObject({ reasonCode: 'damaged', totalOutgoingValue: 300 });
    expect(await refusal(s.inT(async (ctx) => entries().create(ctx, { plantId: s.t.ahd, purpose: 'material_receipt', items: [{ itemId: s.t.paper, qty: 4 }] }, await s.who('bina')), 'bina')))
      .toBe('Row 1: a Material Receipt row needs its target place');
    expect(await refusal(s.inT(async (ctx) => entries().create(ctx, { plantId: s.t.ahd, purpose: 'material_receipt', toStorageLocationId: s.t.store, items: [{ itemId: s.t.paper, qty: 4 }] }, await s.who('bina')), 'bina')))
      .toBe('Row 1 (Art Card - 300 GSM - ITC): Main store has no Art Card - 300 GSM - ITC to take a rate from: give its basic rate');
    // Cancelled: reversed
    await s.inT(async (ctx) => entries().cancel(ctx, issue.entry.id, 'found it again', await s.who('bina')), 'bina');
    expect(await lot(s.t.ink)).toEqual({ quantity: 4, value: 1200 });
  });

  test('Repack: a reel cut to sheets and a leftover strip; the sheets take what the reel gave out, less the leftover at its own rate (ERPNext set_basic_rate)', async () => {
    await opening(reel, 500, 60, undefined, floor);
    const repack = await entered({
      purpose: 'repack', fromStorageLocationId: floor, toStorageLocationId: floor,
      items: [
        { itemId: reel, qty: 100 },
        { itemId: sheet, qty: 1000, isFinishedItem: true },
        { itemId: leftover, qty: 4, isFinishedItem: false, basicRate: 20 },
      ],
    });
    // Consumed 100 Kg × 60 = 6000; the leftover 4 Kg × 20 = 80; the sheets 5920
    expect(repack.materialDocument.movements.map((m) => [m.movementType, m.quantity, m.value])).toEqual([['repack_out', -100, -6000], ['repack_in', 4, 80], ['repack_finished', 1000, 5920]]);
    expect(repack.entry).toMatchObject({ totalOutgoingValue: 6000, totalIncomingValue: 6000, valueDifference: 0 });
    expect(repack.entry.items.find((r) => r.itemId === sheet)).toMatchObject({ amount: 5920, valuationRate: 5.92, isFinishedItem: true });
    // Two finished items share by quantity; one rated by hand takes its own
    const two = await entered({
      purpose: 'repack', fromStorageLocationId: floor, toStorageLocationId: floor,
      items: [{ itemId: reel, qty: 30 }, { itemId: sheet, qty: 100, targetStorageLocationId: floor }, { itemId: leftover, qty: 200, isFinishedItem: true }, { itemId: s.t.ink, qty: 1, isFinishedItem: true, setBasicRateManually: true, basicRate: 100 }],
    });
    expect(two.materialDocument.movements.map((m) => [m.movementType, m.quantity, m.value])).toEqual([['repack_out', -30, -1800], ['repack_finished', 1, 100], ['repack_finished', 100, 566.6667], ['repack_finished', 200, 1133.3333]]);
    expect(await refusal(s.inT(async (ctx) => entries().create(ctx, { plantId: s.t.ahd, purpose: 'repack', fromStorageLocationId: floor, toStorageLocationId: floor, items: [{ itemId: reel, qty: 1 }, { itemId: sheet, qty: 10, isFinishedItem: true }, { itemId: leftover, qty: 1, isFinishedItem: false, basicRate: 999 }] }, await s.who('bina')), 'bina')))
      .toBe('The other items made and the rows rated by hand are worth more (999) than what the repack consumes (60): lower their rates');
    expect(await refusal(s.inT(async (ctx) => entries().create(ctx, { plantId: s.t.ahd, purpose: 'repack', toStorageLocationId: floor, items: [{ itemId: sheet, qty: 10, isFinishedItem: true }] }, await s.who('bina')), 'bina')))
      .toBe('A Repack consumes at least one item (a row with a source place)');
    // Cancelling the first one is refused once its sheets were used
    await post({ lines: [{ movementType: 'issue', itemId: sheet, storageLocationId: floor, quantity: 1000 }] });
    expect(await refusal(s.inT(async (ctx) => entries().cancel(ctx, repack.entry.id, 'cut wrong', await s.who('bina')), 'bina'))).toMatch(/can't be cancelled: Not enough stock of Kraft sheet 20 x 30/);
  });

  test('rejected by the approver: nothing posted; it is edited and submitted again', async () => {
    const e = await s.inT(async (ctx) => entries().create(ctx, { plantId: s.t.ahd, purpose: 'material_receipt', toStorageLocationId: s.t.store, items: [{ itemId: s.t.ink, qty: 4, basicRate: 300 }] }, await s.who('bina')), 'bina');
    await s.inT(async (ctx) => entries().submit(ctx, e.id, await s.who('bina')), 'bina');
    expect((await s.inT(async (ctx) => entries().decide(ctx, await s.who('vikram'), e.id, 'reject', 'Rate is 280'), 'vikram')).status).toBe('rejected');
    expect(await lot(s.t.ink)).toEqual({ quantity: 0, value: 0 });
    expect((await s.inT(async (ctx) => entries().submit(ctx, e.id, await s.who('bina')), 'bina')).status).toBe('pending_approval');
  });
});

describe('Stock Entry Type (ERPNext)', () => {
  test('one standard type per purpose, made when missing; a standard type keeps its name, purpose and stays active; more may be added; a transfer names Material Transfer', async () => {
    const types = app.get(StockEntryTypesService);
    await s.inT((ctx) => types.ensureStandard(ctx));
    const list = await s.inT((ctx) => types.list(ctx));
    expect(list.filter((t) => t.isStandard).map((t) => t.name).sort()).toEqual(['Manufacture', 'Material Consumption for Manufacture', 'Material Issue', 'Material Receipt', 'Material Transfer', 'Material Transfer for Manufacture', 'Repack', 'Send to Subcontractor']);
    const repack = list.find((t) => t.purpose === 'repack') as (typeof list)[number];
    expect(await refusal(s.inT((ctx) => types.update(ctx, repack.id, { name: 'Cutting' })))).toBe('Repack is the standard Repack type: it keeps its name and purpose. Add a new type instead');
    expect(await refusal(s.inT((ctx) => types.setStatus(ctx, repack.id, 0)))).toBe('Repack is the standard Repack type: it stays active');
    const cut = await s.inT((ctx) => types.create(ctx, { name: 'Reel to Sheets', purpose: 'Repack' }));
    expect(cut).toMatchObject({ purpose: 'repack', purposeLabel: 'Repack', isStandard: false });
    expect(await refusal(s.inT((ctx) => types.create(ctx, { name: 'reel to sheets', purpose: 'repack' })))).toBe('Stock Entry Type Reel to Sheets already exists');
    // An entry of the new type; then its purpose stays
    await opening(reel, 50, 60, undefined, floor);
    await entered({ stockEntryTypeId: cut.id, fromStorageLocationId: floor, toStorageLocationId: floor, items: [{ itemId: reel, qty: 10 }, { itemId: sheet, qty: 100, isFinishedItem: true }] });
    expect(await refusal(s.inT((ctx) => types.update(ctx, cut.id, { purpose: 'material_issue' })))).toBe('Reel to Sheets is on 1 document: its purpose stays Repack. Add a new type for Material Issue');
    expect(await refusal(s.inT(async (ctx) => entries().create(ctx, { plantId: s.t.ahd, stockEntryTypeId: list.find((t) => t.purpose === 'manufacture')?.id, items: [{ itemId: reel, qty: 1 }] }, await s.who('bina')), 'bina')))
      .toMatch(/^Manufacture is a Manufacture type: its stock is posted by Production Receipt/);
    // A stock transfer is a Material Transfer
    await opening(s.t.paper, 100, 4);
    const rack = await s.inT((ctx) => app.get(OrgService).createStorageLocation(ctx, { plantId: s.t.ahd, code: 'RACK2', name: 'Second store' }));
    const trf = await s.inT((ctx) => app.get(StockTransferService).create(ctx, { plantId: s.t.ahd, purpose: 'transfer', fromLocationId: s.t.store, toLocationId: rack.id, lines: [{ itemId: s.t.paper, storageLocationId: s.t.store, quantity: 10 }] }));
    const [row] = (await owner.query(`select t.name from stock_transfers x join stock_entry_types t on t.id = x.stock_entry_type_id where x.id = $1`, [trf.id])).rows;
    expect(row.name).toBe('Material Transfer');
  });
});

describe('over the screens\' API', () => {
  test('Stock Entry Types (the standard ones made on the first read) and a Material Receipt made, submitted, approved and posted; rights by plant', async () => {
    const as = (name: string) => ({
      get: (p: string) => http().get(`/compat/admin/inventory${p}`).set('Authorization', `Bearer ${s.t.users[name].token}`),
      post: (p: string, body: object = {}) => http().post(`/compat/admin/inventory${p}`).set('Authorization', `Bearer ${s.t.users[name].token}`).send(body),
    });
    const L = (id: string) => legacyId(id) as string;
    const options = (await as('bina').get('/stock-entry-types/options')).body.data;
    expect(options.types.map((t: { name: string }) => t.name)).toEqual(['Material Issue', 'Material Receipt', 'Repack']);
    expect(options.purposes.find((p: { value: string }) => p.value === 'manufacture')).toMatchObject({ label: 'Manufacture', postedBy: 'Production Receipt', onItsOwn: false });
    const receiptType = options.types.find((t: { name: string }) => t.name === 'Material Receipt')._id;
    const made = await as('bina').post('/stock-entries', { plantId: L(s.t.ahd), stockEntryTypeId: receiptType, toStorageLocationId: L(s.t.store), items: [{ itemId: L(s.t.ink), qty: 2, basicRate: 410 }] });
    expect([made.status, made.body.message, made.body.data.status, made.body.data.purposeLabel, made.body.data.items[0].amount]).toEqual([201, 'Stock Entry saved as a draft', 'draft', 'Material Receipt', 820]);
    const id = made.body.data._id;
    expect((await as('bina').post(`/stock-entries/${id}/submit`)).body).toMatchObject({ message: 'Stock Entry submitted for approval', data: { status: 'pending_approval', submittedValue: 820 } });
    expect((await as('vikram').post(`/stock-entries/${id}/approve`)).body).toMatchObject({ data: { status: 'approved' } });
    expect((await as('bina').post(`/stock-entries/${id}/post`)).body).toMatchObject({ message: 'Stock Entry submitted to stock', data: { status: 'submitted', postedValue: 820 } });
    const list = (await as('vikram').get('/stock-entries?purpose=material_receipt')).body.data;
    expect(list.data.map((r: { number: string; stockEntryTypeName: string }) => r.stockEntryTypeName)).toEqual(['Material Receipt']);
    // At a plant where Bina holds no right
    const vapi = await as('bina').post('/stock-entries', { plantId: L(s.t.vapi), purpose: 'material_receipt', items: [{ itemId: L(s.t.ink), qty: 1, basicRate: 1 }] });
    expect(vapi.status).toBe(403);
  });
});
