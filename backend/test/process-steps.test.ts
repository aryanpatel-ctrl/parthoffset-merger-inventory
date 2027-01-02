/**
 * Process steps on the database: made from a Job Sheet per kind (a printing plate from the sheet's colours and
 * machine; a coating plate only with a coating that needs one; a die drawing only when die cut; foils and emboss one
 * per ArtWork that has them), one open per sheet, kind and ArtWork, linked from the sheet; a Job Sheet edit never
 * revives or rewrites a cancelled step (an ArtWork taken off cancels its open ones); sent only to someone with an
 * email and with the file; the vendor's tracking link (wrong, expired, withdrawn: the same 404; viewed once, no other
 * write; the response on the page, append-only); the designer's decision on a die drawing only after a response;
 * done; cancel and reinstate; a repeat order reusing its tool, a tool registered from an approved die; steps shown
 * with their sheet; rights per kind and plant.
 */
import { sql } from 'drizzle-orm';
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { AccessService } from '../src/core/authz/access.service';
import { DocumentService } from '../src/core/documents/documents.service';
import { DomainError } from '../src/core/domain-error';
import { EventDispatcher } from '../src/core/events/event-dispatcher';
import { OrgService } from '../src/core/org/org.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { gstinCheckChar } from '../src/core/tax/gstin';
import { Ctx, DbService } from '../src/db/db.service';
import { localToday } from '../src/common/local-dates';
import { CategoriesService } from '../src/modules/masters/categories.service';
import { ClientsService } from '../src/modules/masters/clients.service';
import { ItemsService } from '../src/modules/masters/items.service';
import { MachinesService } from '../src/modules/masters/machines.service';
import { OrderModesService } from '../src/modules/masters/order-modes.service';
import { PaperTypesService } from '../src/modules/masters/paper-types.service';
import { ProcessOptionsService } from '../src/modules/masters/process-options.service';
import { ProductsService } from '../src/modules/masters/products.service';
import { SuppliersService } from '../src/modules/masters/suppliers.service';
import { ToolsService } from '../src/modules/masters/tools.service';
import { hashOf, newSecret } from '../src/modules/process-steps/domain/tokens';
import { ProcessStepsService, SendInput, SentLink } from '../src/modules/process-steps/process-steps.service';
import { VendorStockService } from '../src/modules/process-steps/vendor-stock.service';
import { JobSheetInput, JobSheetService } from '../src/modules/production/job-sheet.service';
import { OrderFlowService } from '../src/modules/sales/order-flow.service';
import { OrderInput, OrdersService } from '../src/modules/sales/orders.service';
import { SobInput, SobService } from '../src/modules/sales/sob.service';
import { legacyId } from '../src/compat/compat-ids';
import { extraPlatesIn } from '../src/modules/process-steps/domain/process-step-rules';
import { StockLedgerService } from '../src/modules/stock/stock-ledger.service';
import { StockTransferService } from '../src/modules/stock/stock-transfer.service';
import { startApp } from './helpers';

/** These sheets have no imposed PDF: completed with the reason, their inks estimated from the sheets (JobSheetService.complete) */
const NO_PDF = { withoutPdfReason: 'No PDF in this test: inks estimated' };

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let db: DbService;
let t: {
  tenantId: string; companyId: string; ahd: string; vapi: string; mode: string; client: string; product: string; product2: string; product3: string; paper: string; pantone: string;
  dripOff: string; varnish: string; ajanta: string; shiv: string; shree: string; machine: string; komori: string; users: Record<string, { id: string; token: string }>;
};

const PDF = 'https://files.example/plates/JS-front.pdf';
const DRIVE = 'https://drive.google.com/file/d/1AbCdEf/view';
const NOT_VALID = { status: false, message: 'This link is not valid' };
const cmyk = { c: true, m: true, y: true, k: true };
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => (e instanceof DomainError ? e.message : e.cause?.message || e.message));
const inT = <T>(work: (ctx: Ctx) => Promise<T>, name = 'admin') => db.inContext({ tenantId: t.tenantId, userId: t.users[name].id }, work);
const year = () => localToday('Asia/Kolkata').slice(0, 4);
const steps = () => app.get(ProcessStepsService);
const sheets = () => app.get(JobSheetService);
const flow = () => app.get(OrderFlowService);
const as = (name: string) => ({ Authorization: `Bearer ${t.users[name].token}` });
const count = async (sql: string, params: unknown[] = []) => (await owner.query(sql, params)).rows[0].n as number;
// An ArtWork set approved here is locked too, as the prepress lead would (Rev3 §01 step 05; artwork.lock_required is on)
const setStatus = (id: string, status: string) => owner.query('update documents set status = $2 where id = $1', [id, status])
  .then((r) => (status === 'approved' ? owner.query('update artworks set locked_at = coalesce(locked_at, now()) where id = $1', [id]).then(() => r) : r));

/** An order made into its SOB (the process given) and its ArtWork (made by the ArtWork module when the SOB completes) */
const order = async (input: Partial<OrderInput> = {}, sob: SobInput = {}) => inT(async (ctx) => {
  const [o] = await app.get(OrdersService).create(ctx, { plantId: t.ahd, orderModeId: t.mode, clientId: t.client, productId: t.product, quantity: 10000, ...input });
  const made = await flow().completeOrder(ctx, o.id);
  await app.get(SobService).update(ctx, made.sob.id, { processSide: 'front', front: { colors: cmyk }, ...sob });
  await flow().completeSob(ctx, made.sob.id);
  const aw = (await app.get(DocumentService).flow(ctx, made.sob.id)).find((f) => f.depth === 1 && f.docType === 'AW');
  return { order: o, sobId: made.sob.id, aw: aw?.id as string, awNumber: aw?.label as string };
});
const plan = (rows: JobSheetInput['rows'], extra: Partial<JobSheetInput> = {}) => inT((ctx) => sheets().create(ctx, {
  // Its press named as typed (case aside); a Vapi sheet names none (the presses stand at Ahmedabad, the main plant)
  plantId: t.ahd, paperItemId: t.paper, paperCut: 2, wastage: 100, jobSize: '20 x 30', machineName: (extra.plantId ?? t.ahd) === t.ahd ? 'heidelberg cd 102' : null,
  frontImageUrl: 'https://files.example/front.png', rows, ...extra,
}));
const make = (sheetId: string, kind: string) => inT((ctx) => steps().makeFromSheet(ctx, { jobSheetId: sheetId, kind }));
const one = async (sheetId: string, kind: string) => (await make(sheetId, kind)).steps[0];
const get = (id: string) => inT((ctx) => steps().get(ctx, id));
const send = (id: string, input: SendInput = {}) => inT((ctx) => steps().send(ctx, id, { supplierId: t.ajanta, sendToVendor: true, fileUrl: PDF, ...input }));
const cancel = (id: string, reason = 'not needed now') => inT((ctx) => steps().cancel(ctx, id, reason));
/** Received, then its QC passed (owner 2026-12-26: Received > QC > Ready): its tool Ready */
const receivedOk = async (id: string, note = 'received') => { await inT((ctx) => steps().markDone(ctx, id, { note })); return inT((ctx) => steps().qc(ctx, id, {})); };
const tokenOf = (links: SentLink[], kind = 'vendor') => (links.find((l) => l.kind === kind) as SentLink).linkPath.split('/').at(-1) as string;
const view = (token: string, company = 'parth') => http().get(`/api/public/process-step/${company}/${token}`);
const respond = (token: string, body: Record<string, unknown> = { answer: 'ready', message: 'Plates ready, dispatch today' }) => http().post(`/api/public/process-step/parth/${token}/response`).send(body);
/** A sheet of one order with a die-cut, foiled and embossed carton (front CMYK + foils, die cut, emboss) */
const fullOrder = (input: Partial<OrderInput> = {}) => order(input, { front: { colors: cmyk, foils: true, foilsDetails: ['Gold'] }, dieCut: true, emboss: true });

beforeAll(async () => {
  ({ app, http } = await startApp());
  owner = new Pool({ connectionString: inject('ownerUrl') });
  db = app.get(DbService);
});
afterAll(async () => { await app.close(); await owner.end(); });

beforeEach(async () => {
  await owner.query(`truncate table ${(await owner.query(`select string_agg(quote_ident(tablename), ', ') as t from pg_tables where schemaname = 'public'`)).rows[0].t} restart identity cascade`);
  const [{ id: tenantId }] = (await owner.query(`insert into tenants (code, name) values ('parth', 'Parth Offset') returning id`)).rows;
  const made = await db.inContext({ tenantId }, async (ctx) => {
    const org = app.get(OrgService);
    const c = await org.createCompany(ctx, { code: 'PARTH', name: 'Parth Offset', gstin: '24AAACP1234A1Z' + gstinCheckChar('24AAACP1234A1Z') });
    const ahd = await org.createPlant(ctx, { companyId: c.id, code: 'AHD', name: 'Ahmedabad' });
    const vapi = await org.createPlant(ctx, { companyId: c.id, code: 'VAPI', name: 'Vapi' });
    const pt = await app.get(PaperTypesService).create(ctx, { name: 'Art Card' });
    const cat = await app.get(CategoriesService).create(ctx, { name: 'Box', paperTypeIds: [pt.id] });
    const mode = await app.get(OrderModesService).create(ctx, { name: 'EMail' });
    const client = await app.get(ClientsService).create(ctx, { name: 'Sun Pharma Ltd', gstin: '27AAPFU0939F1ZV', addresses: [{ kind: 'office', address: '17 B Mahal Industrial Estate', state: 'Maharashtra', city: 'Mumbai', district: 'Mumbai', pincode: '400093' }] });
    const products = app.get(ProductsService);
    const items = app.get(ItemsService);
    const options = app.get(ProcessOptionsService);
    const sup = app.get(SuppliersService);
    const unregistered = { gstRegistrationType: 'unregistered' };
    return {
      companyId: c.id, ahd: ahd.id, vapi: vapi.id, mode: mode.id, client: client.id,
      product: (await products.create(ctx, { name: 'Pantop 40 carton', categoryId: cat.id, clientId: client.id, gsm: 300, rate: 12.5 })).id,
      product2: (await products.create(ctx, { name: 'Pantop 20 carton', categoryId: cat.id, clientId: client.id, gsm: 300, rate: 9 })).id,
      product3: (await products.create(ctx, { name: 'Pantop 10 carton', categoryId: cat.id, clientId: client.id, gsm: 300, rate: 7 })).id,
      paper: (await items.create(ctx, { itemType: 'paper', attributes: { quality: 'Art Card', gsm: 300, mill: 'ITC', widthIn: 20, lengthIn: 30 } })).id,
      pantone: (await items.create(ctx, { itemType: 'ink', name: 'Pantone 186 C' })).id,
      // The foils the orders name (owner 2026-11-21: a foil from the Foil type master)
      foils: await Promise.all(['Gold', 'Silver'].map((name) => options.create(ctx, { kind: 'foil_type', name }))),
      dripOff: (await options.create(ctx, { kind: 'coating', name: 'Drip Off', needsPlate: true })).id,
      varnish: (await options.create(ctx, { kind: 'coating', name: 'Gloss Varnish' })).id,
      ajanta: (await sup.create(ctx, { name: 'Ajanta Plates', ...unregistered, email: 'patelaryan2707+orders-ajantaplates-in@gmail.com', roles: ['tooling'] })).id,
      shiv: (await sup.create(ctx, { name: 'Shiv Dies', ...unregistered, roles: ['tooling'] })).id,
      shree: (await sup.create(ctx, { name: 'Shree Paper Mart', ...unregistered, email: 'patelaryan2707+sales-shree-in@gmail.com' })).id,
      machine: (await app.get(MachinesService).create(ctx, { name: 'Heidelberg CD 102', machineType: 'Printing', plateType: 'CTP', plateLengthMm: 790, plateWidthMm: 1030, gripperMm: 10 })).id,
      komori: (await app.get(MachinesService).create(ctx, { name: 'Komori LS 40', machineType: 'Printing' })).id,
    };
  });
  const hash = await bcrypt.hash('pw', 4);
  const role = async (name: string, perms: string[]) => (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [tenantId, name, perms])).rows[0].id;
  const crud = (r: string) => ['create', 'read', 'update', 'delete'].map((a) => `${r}_${a}`);
  const assignments: [string, string, string | null][] = [
    ['admin', await role('Admin', ['*']), null],
    ['plates', await role('Plate maker', crud('printingPlate')), made.ahd],
    ['designer', await role('Die designer', ['dieDrawing_create', 'dieDrawing_read', 'dieDrawing_update']), made.ahd],
    ['planner', await role('Planner', ['jobSheetPreparation_read', 'jobcardgenerate_read']), made.ahd],
    // The auditors: audit_read for the whole tenant, and for one plant only
    ['auditor', await role('Auditor', ['audit_read']), null],
    ['plantAuditor', await role('Plant auditor', ['audit_read']), made.ahd],
  ];
  const users: Record<string, { id: string; token: string }> = {};
  for (const [name, roleId, plantId] of assignments) {
    const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [tenantId, name, hash])).rows;
    await db.inContext({ tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId }));
    users[name] = { id, token: (await http().post('/admin/auth/login').send({ userName: name, password: 'pw', company: 'parth' })).body.accessToken };
  }
  t = { tenantId, ...made, users };
});

describe('made from a Job Sheet', () => {
  test('per kind: a printing plate from the sheet\'s colours and machine, a die drawing when die cut, foils and emboss per ArtWork that has them; linked from the sheet', async () => {
    const b = await order({ productId: t.product2 }, {
      processSide: 'both', front: { colors: { ...cmyk, pantone: true }, pantoneInkIds: [t.pantone], foils: true, foilsDetails: ['Gold'] }, back: { colors: { k: true } }, dieCut: true, emboss: true,
    });
    const sheet = await plan([{ artworkId: b.aw, ups: 2, productionQty: 10000 }]);
    const plate = await one(sheet.id, 'printing-plate');
    // Front: CMYK + one Pantone = 5 plates; back: black = 1; the machine named on the sheet, from the machine master
    expect(plate).toMatchObject({
      number: `PS-${year()}-0001`, status: 'pending', plateStatus: 'Not Sent', kind: 'printing_plate', kindLabel: 'Printing Plate', artworkId: null, currentRound: 0,
      details: { kind: 'printing_plate', frontPlates: 5, backPlates: 1, extras: [] },
      machine: { id: t.machine, name: 'Heidelberg CD 102', plateLengthMm: 790, plateWidthMm: 1030, gripperMm: 10 },
      sheet: { id: sheet.id, number: sheet.number }, sides: { front: { c: true, pantoneInkIds: [t.pantone] }, back: { c: false, k: true } },
    });
    expect(plate.rows.map((r) => r.artworkNumber)).toEqual([b.awNumber]);
    // A coating plate only for a coating that needs its own plate (Drip Off); a die drawing only when die cut
    expect(await refusal(make(sheet.id, 'coating_plate'))).toBe(`No artwork on ${sheet.number} has a coating that needs its own plate (as Drip Off)`);
    const die = await one(sheet.id, 'dieDrawing');
    // A die drawing auto unless said; foils sides and emboss new (no block reused)
    expect([die.kind, die.machine, die.rows.map((r) => r.artworkNumber), die.details]).toEqual(['die_drawing', null, [b.awNumber], { kind: 'die_drawing', reference: null, revisions: [], drawingType: 'auto' }]);
    const foils = await make(sheet.id, 'foils');
    expect(foils.steps.map((s) => [s.artworkId, s.artwork?.number, s.details, s.toolToReuse])).toEqual([[b.aw, b.awNumber, {
      kind: 'foils', front: { on: true, colours: ['Gold'], description: null, mode: 'new' }, back: { on: false, colours: [], description: null, mode: 'new' },
    }, null]]);
    const emboss = await one(sheet.id, 'emboss');
    expect([emboss.artworkId, emboss.details]).toEqual([b.aw, { kind: 'emboss', description: null, mode: 'new' }]);
    expect(await refusal(make(sheet.id, 'foils'))).toBe(`Every artwork on ${sheet.number} with foils already has its step: ${b.awNumber} already has ${foils.steps[0].number} (pending)`);
    expect(await refusal(make(sheet.id, 'lamination'))).toBe('The process is one of: printing_plate, coating_plate, die_drawing, foils, emboss');

    // The sheet → its steps (processed_as); a coating plate for a sheet with Drip Off
    const sheetFlow = await inT((ctx) => app.get(DocumentService).flow(ctx, sheet.id));
    expect(sheetFlow.filter((f) => f.depth === 1 && f.docType === 'PS').map((f) => [f.label, f.relation])).toEqual([
      [plate.number, 'processed_as'], [die.number, 'processed_as'], [foils.steps[0].number, 'processed_as'], [`PS-${year()}-0004`, 'processed_as'],
    ]);
    const c = await order({ productId: t.product3 }, { processSide: 'both', front: { colors: cmyk }, back: { colors: { k: true }, coatingIds: [t.dripOff] } });
    // A sheet can't name a machine the plant has not (owner 2026-11-02: Job Sheets are linked to their machine)
    expect(await refusal(plan([{ artworkId: c.aw, ups: 4, productionQty: 10000 }], { machineName: 'Komori' }))).toBe('No machine is called Komori in this plant: add it to the machine master, or leave the machine empty');
    const coated = await plan([{ artworkId: c.aw, ups: 4, productionQty: 10000 }], { machineName: null });
    expect(await one(coated.id, 'coating-plate')).toMatchObject({ kind: 'coating_plate', machine: null, details: { kind: 'coating_plate', plates: 1, colourCode: null, extras: [] } });
    // Each coating that needs a plate is its own step with its plates (the old team's Drip Off / UV Matte records, 1-9 each)
    const uvMatte = (await inT((ctx) => app.get(ProcessOptionsService).create(ctx, { kind: 'coating', name: 'UV Matte', needsPlate: true }))).id;
    const u = await order({ productId: t.product2 }, { processSide: 'both', front: { colors: cmyk, coatingIds: [uvMatte] }, back: { colors: { k: true }, coatingIds: [t.dripOff, t.varnish] } });
    const twoCoatings = await plan([{ artworkId: u.aw, ups: 4, productionQty: 10000 }], { machineName: null });
    const ask = (coatingPlates: unknown) => inT((ctx) => steps().makeFromSheet(ctx, { jobSheetId: twoCoatings.id, kind: 'coating_plate', coatingPlates }));
    expect(await refusal(ask({ [uvMatte]: 10 }))).toBe('UV Matte: the plates are a whole number from 1 to 9');
    expect(await refusal(ask({ [t.varnish]: 1 }))).toBe('A coating asked is not one of this sheet\'s coatings that need a plate');
    expect(await refusal(inT((ctx) => steps().makeFromSheet(ctx, { jobSheetId: twoCoatings.id, kind: 'die_drawing', coatingPlates: { [uvMatte]: 1 } })))).toBe('Only a coating plate step has plates per coating');
    const perCoating = (await ask({ [uvMatte]: 3 })).steps;
    expect(perCoating.map((s) => [s.coatingId, s.coatingName, s.details])).toEqual([
      [uvMatte, 'UV Matte', { kind: 'coating_plate', plates: 3, colourCode: null, extras: [], coatings: [{ id: uvMatte, name: 'UV Matte', plates: 3 }] }],
      [t.dripOff, 'Drip Off', { kind: 'coating_plate', plates: 1, colourCode: null, extras: [], coatings: [{ id: t.dripOff, name: 'Drip Off', plates: 1 }] }],
    ]);
    expect(await refusal(ask(undefined))).toBe(`Every coating on ${twoCoatings.number} that needs a plate already has its step: UV Matte already has ${perCoating[0].number} (pending); Drip Off already has ${perCoating[1].number} (pending)`);
    // One cancelled: made again for its coating only
    await cancel(perCoating[1].id, 'plate made wrong');
    expect((await ask(undefined)).steps.map((s) => s.coatingName)).toEqual(['Drip Off']);
    expect(await refusal(make(coated.id, 'die_drawing'))).toBe(`No artwork on ${coated.number} is die cut: it needs no die drawing`);
    expect(await refusal(make(coated.id, 'foils'))).toBe(`No artwork on ${coated.number} has foils`);
  });

  test('one per sheet and kind (open or finished): cancelled (with a reason) a new one may follow; reinstated only while no other is kept', async () => {
    const a = await order();
    const sheet = await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }]);
    const first = await one(sheet.id, 'printing_plate');
    expect(await refusal(make(sheet.id, 'printing_plate'))).toBe(`${sheet.number} already has ${first.number} (pending) for its printing plate`);
    expect(await refusal(cancel(first.id, ' '))).toBe(`A reason is required to cancel ${first.number}`);
    expect(await refusal(cancel(first.id, 'no'))).toBe(`The reason to cancel ${first.number} needs at least 5 characters`);
    expect((await cancel(first.id, 'wrong plate size')).cancelReason).toBe('wrong plate size');
    const second = await one(sheet.id, 'printing_plate');
    const reinstate = (id: string) => inT((ctx) => steps().reinstate(ctx, id, 'plate size was right'));
    expect(await refusal(reinstate(first.id))).toBe(`Can't reinstate ${first.number}: ${second.number} (pending) is the printing plate step on ${sheet.number}`);
    expect(await refusal(reinstate(second.id))).toBe(`Can't reinstate ${second.number}: it is pending`);
    await cancel(second.id, 'made twice');
    expect(await reinstate(first.id)).toMatchObject({ status: 'pending', cancelReason: null });
    // Finished, it still is the sheet's: no second one, none reinstated beside it (more plates are its extra plates)
    await inT((ctx) => steps().markDone(ctx, first.id, { note: 'plates in' }));
    expect(await refusal(make(sheet.id, 'printing_plate'))).toBe(`${sheet.number} already has ${first.number} (done) for its printing plate`);
    expect(await refusal(reinstate(second.id))).toBe(`Can't reinstate ${second.number}: ${first.number} (done) is the printing plate step on ${sheet.number}`);
    // Two at the same moment on a new sheet: one step
    const other = await plan([{ artworkId: (await order({ productId: t.product2 })).aw, ups: 4, productionQty: 10000 }]);
    const both = await Promise.all([1, 2].map(() => refusal(make(other.id, 'printing_plate'))));
    expect(both.filter((x) => x === null)).toHaveLength(1);
    expect(both.find((x) => x !== null)).toMatch(new RegExp(`^${other.number} already has PS-\\d{4}-\\d{4} \\(pending\\) for its printing plate$`));
  });

  test('a Job Sheet edit never revives or rewrites a cancelled step; an ArtWork taken off cancels its open foils and emboss steps', async () => {
    const a = await order();
    const b = await fullOrder({ productId: t.product2 });
    const sheet = await plan([{ artworkId: b.aw, ups: 2, productionQty: 10000 }]);
    const die = await one(sheet.id, 'die_drawing');
    const foils = await one(sheet.id, 'foils');
    const emboss = await one(sheet.id, 'emboss');
    const plate = await one(sheet.id, 'printing_plate');
    await cancel(die.id, 'die made in house');
    await cancel(emboss.id, 'emboss dropped by the client');
    const rowOf = async (id: string) => (await owner.query('select p.*, d.status, d.updated_at as doc_updated from process_steps p join documents d on d.id = p.id where p.id = $1', [id])).rows[0];
    const before = { die: await rowOf(die.id), emboss: await rowOf(emboss.id), plate: await rowOf(plate.id) };
    const changes = (id: string) => count('select count(*)::int as n from change_log where doc_id = $1', [id]);
    const logged = { die: await changes(die.id), emboss: await changes(emboss.id), plate: await changes(plate.id) };

    // The sheet saved (the current app's save set the die drawing active again and rewrote the plate)
    await inT((ctx) => sheets().update(ctx, sheet.id, { notes: 'night shift', machineName: 'Komori LS 40', wastage: 200 }));
    expect(await rowOf(die.id)).toEqual(before.die);
    expect(await rowOf(plate.id)).toEqual(before.plate);
    // B taken off (A put on the sheet instead): its open foils step is cancelled, its cancelled emboss step left as it was
    expect((await get(foils.id)).status).toBe('pending');
    await inT((ctx) => sheets().update(ctx, sheet.id, { rows: [{ artworkId: a.aw, ups: 4, productionQty: 10000 }], reason: 'B printed alone' }));
    expect(await get(foils.id)).toMatchObject({ status: 'cancelled', cancelReason: `Artwork removed from Job Sheet ${sheet.number}`, artwork: { number: b.awNumber, onSheet: false } });
    expect(await rowOf(emboss.id)).toEqual(before.emboss);
    expect([await changes(die.id), await changes(emboss.id), await changes(plate.id)]).toEqual([logged.die, logged.emboss, logged.plate]);
    expect(await refusal(inT((ctx) => steps().reinstate(ctx, foils.id)))).toBe(`Can't reinstate ${foils.number}: ${b.awNumber} is no longer on ${sheet.number}`);
    expect(await refusal(make(sheet.id, 'foils'))).toBe(`No artwork on ${sheet.number} has foils`);
    // Making the steps again makes new ones; the cancelled stay cancelled
    await inT((ctx) => sheets().update(ctx, sheet.id, { rows: [{ artworkId: b.aw, ups: 2, productionQty: 10000 }] }));
    const again = await one(sheet.id, 'die_drawing');
    expect([again.status, (await get(die.id)).status]).toEqual(['pending', 'cancelled']);
  });
});

describe('an order\'s quantity change', () => {
  test('a batch the order drops takes its ArtWork off a pending sheet: its open foils step is cancelled', async () => {
    const d = await fullOrder({ quantity: undefined, batchRequired: true, batches: [{ name: 'D1', quantity: 6000, mfgDate: '10/2026', expDate: '09/2028' }, { name: 'D2', quantity: 4000, mfgDate: '10/2026', expDate: '09/2028' }] });
    const [d1, d2] = (await inT((ctx) => app.get(OrdersService).get(ctx, d.order.id))).batches;
    const sheet = await plan([{ artworkId: d.aw, batches: [{ batchId: d2.id, ups: 2, productionQty: 4000 }] }]);
    const foils = await one(sheet.id, 'foils');
    await inT((ctx) => flow().updateQuantity(ctx, d.sobId, { quantity: 6000, reason: 'client dropped D2', batches: [{ id: d1.id, name: 'D1', quantity: 6000 }] }));
    expect((await inT((ctx) => sheets().get(ctx, sheet.id))).rows).toEqual([]);
    expect(await get(foils.id)).toMatchObject({ status: 'cancelled', cancelReason: `Artwork removed from Job Sheet ${sheet.number}` });
  });
});

describe('sent to the vendor', () => {
  test('no "Goes to" (owner 2026-12-25): a vendor with no email, none ticked: sent all the same, no email and no link', async () => {
    const a = await order();
    const sheet = await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }]);
    const plate = await one(sheet.id, 'printing_plate');
    const sent = await send(plate.id, { supplierId: t.shiv, sendToVendor: false });
    expect(sent.links).toEqual([]);
    expect(sent.step).toMatchObject({ status: 'sent', plateStatus: 'Sent to Vendor', currentRound: 1, supplier: { name: 'Shiv Dies' } });
    expect(await count('select count(*)::int as n from process_step_tokens where step_id = $1', [plate.id])).toBe(0);
    // Ticked, the vendor still needs an email
    expect(await refusal(send(plate.id, { supplierId: t.shiv }))).toBe('Shiv Dies has no email: add it on the supplier, or send to a manual email instead');
  });

  test('only to someone with an email, with the file (a plate\'s a CDR or PDF); one hashed link per recipient; the event for the mailer', async () => {
    const a = await order();
    const sheet = await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }]);
    const plate = await one(sheet.id, 'printing_plate');
    expect(await refusal(send(plate.id, { sendToVendor: false, supplierId: null }))).toBe('Choose the vendor (a supplier with the tooling role)');
    expect(await refusal(send(plate.id, { supplierId: t.shiv }))).toBe('Shiv Dies has no email: add it on the supplier, or send to a manual email instead');
    expect(await refusal(send(plate.id, { supplierId: t.shree }))).toBe('Shree Paper Mart is not a tooling vendor: give the supplier the tooling role first');
    expect(await refusal(send(plate.id, { supplierId: null }))).toBe('Choose the vendor (a supplier with the tooling role)');
    expect(await refusal(send(plate.id, { fileUrl: '' }))).toBe('Give the file: its Google Drive link');
    expect(await refusal(send(plate.id, { fileUrl: 'https://files.example/front.png' }))).toBe('A printing plate file is a CDR (.cdr) or PDF (.pdf): link to one');
    expect(await refusal(send(plate.id, { fileUrl: DRIVE }))).toBe('A printing plate file is a CDR (.cdr) or PDF (.pdf): give the file\'s name with its Google Drive link');
    expect(await refusal(send(plate.id, { emailRecipients: { sendToManual: true, manualEmail: 'not-an-email' }, sendToVendor: false }))).toBe('Not a valid manual email 1: not-an-email');
    // Nothing was written by the refusals
    expect([(await get(plate.id)).status, await count('select count(*)::int as n from process_step_rounds')]).toEqual(['pending', 0]);

    // The vendor without an email still makes it: sent to a typed email (the current app's names)
    const viaCc = await inT((ctx) => steps().send(ctx, plate.id, {
      supplierId: t.shiv, emailRecipients: { sendToVendor: false, sendToManual: true, manualEmail: 'hetnpatel2004+prepress-parthoffset-in@gmail.com' }, plateFileUrl: DRIVE, fileName: 'JS front.cdr', plateRequirements: 'CTP, 0.3 mm',
    }));
    expect(viaCc.links.map((l) => [l.email, l.kind])).toEqual([['hetnpatel2004+prepress-parthoffset-in@gmail.com', 'manual']]);
    expect(viaCc.step).toMatchObject({ status: 'sent', plateStatus: 'Sent to Vendor', currentRound: 1, supplier: { name: 'Shiv Dies' }, fileUrl: DRIVE, fileName: 'JS front.cdr', requirements: 'CTP, 0.3 mm', designerId: t.users.admin.id });
    // Sent again to the vendor and a CC: the next round, the earlier link withdrawn
    const sent = await send(plate.id, { emailRecipients: { sendToManual: true, manualEmail: 'hetnpatel2004+cc-parthoffset-in@gmail.com' }, requirements: 'Gripper 10 mm' });
    expect(sent.links.map((l) => [l.email, l.kind, l.linkPath.startsWith('/public/process-step/parth/')])).toEqual([['patelaryan2707+orders-ajantaplates-in@gmail.com', 'vendor', true], ['hetnpatel2004+cc-parthoffset-in@gmail.com', 'manual', true]]);
    const step = sent.step;
    expect([step.currentRound, step.rounds.map((r) => [r.roundNo, r.supplierName, r.latest, r.links.map((l) => [l.email, l.revokedReason])])]).toEqual([2, [
      [1, 'Shiv Dies', false, [['hetnpatel2004+prepress-parthoffset-in@gmail.com', 'withdrawn']]], [2, 'Ajanta Plates', true, [['patelaryan2707+orders-ajantaplates-in@gmail.com', null], ['hetnpatel2004+cc-parthoffset-in@gmail.com', null]]],
    ]]);
    // What went out is kept as it was (point in time): the machine, the sheet, the plates
    expect(step.rounds[1].snapshot).toMatchObject({
      sheetNumber: sheet.number, machine: { name: 'Heidelberg CD 102', plateLengthMm: 790 }, rows: [{ artworkNumber: a.awNumber, productName: 'Pantop 40 carton', ups: 4 }],
      sides: { front: { c: true, m: true, y: true, k: true, pantoneInks: [] } }, details: { frontPlates: 4, backPlates: 0 },
    });
    // Only hashes are kept; the raw link is only in the answer and the event
    const raw = tokenOf(sent.links);
    expect(await count('select count(*)::int as n from process_step_tokens where token_hash = $1', [raw])).toBe(0);
    expect(await count('select count(*)::int as n from process_step_tokens where token_hash = $1', [hashOf(raw)])).toBe(1);
    const events = (await owner.query(`select payload from outbox_events where type = 'PS.send_link' order by created_at`)).rows;
    expect(events).toHaveLength(2);
    expect(events[1].payload).toMatchObject({ number: plate.number, kind: 'printing_plate', round: 2, sheetNumber: sheet.number, vendorName: 'Ajanta Plates', fileUrl: PDF, requirements: 'Gripper 10 mm', products: ['Pantop 40 carton'] });
    expect(events[1].payload.recipients.map((r: SentLink) => r.linkPath)).toEqual(sent.links.map((l) => l.linkPath));
    // A step's own details edited while open: the machine (a plate's), its plates
    const edited = await inT((ctx) => steps().update(ctx, plate.id, { details: { backPlates: 1, extras: [{ date: '2026-10-30', side: 'front', colour: 'k', reason: 'Scratched on press' }] }, reason: 'black redone' }));
    expect(edited.details).toMatchObject({ frontPlates: 4, backPlates: 1, extras: [{ colour: 'k', reason: 'Scratched on press' }] });
    expect(edited.rounds[1].snapshot.details).toMatchObject({ backPlates: 0, extras: [] });
    expect(await refusal(inT((ctx) => steps().update(ctx, plate.id, { machineId: t.client })))).toBe('Machine not found');
    const die = await one((await plan([{ artworkId: (await fullOrder({ productId: t.product2 })).aw, ups: 2, productionQty: 10000 }])).id, 'die_drawing');
    expect(await refusal(inT((ctx) => steps().update(ctx, die.id, { machineId: t.machine })))).toBe('Only a plate is made for a machine');
  });
});

describe('the vendor\'s tracking page', () => {
  test('a wrong, malformed, other company\'s, expired or withdrawn link: the same 404; a cancelled step\'s links stop', async () => {
    const a = await order();
    const plate = await one((await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }])).id, 'printing_plate');
    const first = await send(plate.id);
    const token = tokenOf(first.links);
    expect((await view(token)).status).toBe(200);
    for (const res of [await view(newSecret().raw), await view('abc'), await view(token, 'bravo'), await view(token.toUpperCase())]) expect([res.status, res.body]).toEqual([404, NOT_VALID]);
    await owner.query(`update process_step_tokens set expires_at = now() - interval '1 minute' where token_hash = $1`, [hashOf(token)]);
    expect([(await view(token)).status, (await respond(token)).body]).toEqual([404, NOT_VALID]);
    await owner.query(`update process_step_tokens set expires_at = now() + interval '1 day' where token_hash = $1`, [hashOf(token)]);
    const second = await send(plate.id);
    expect([(await view(token)).body, (await view(tokenOf(second.links))).status]).toEqual([NOT_VALID, 200]);
    await cancel(plate.id, 'job dropped');
    expect((await view(tokenOf(second.links))).body).toEqual(NOT_VALID);
    expect((await get(plate.id)).rounds[1].links[0].revokedReason).toBe('cancelled');
  });

  test('viewed the first time it is opened, nothing written after; the vendor answers on the page (append-only), not by email', async () => {
    const a = await order();
    const sheet = await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }]);
    const plate = await one(sheet.id, 'printing_plate');
    const { links } = await send(plate.id, { emailRecipients: { sendToManual: true, manualEmail: 'hetnpatel2004+cc-parthoffset-in@gmail.com' }, requirements: 'CTP plates' });
    const page = await view(tokenOf(links));
    expect([page.status, page.body.message]).toEqual([200, 'Process step']);
    expect(page.body.data).toMatchObject({
      number: plate.number, kind: 'printing_plate', kindLabel: 'Printing Plate', status: 'viewed', plateStatus: 'Viewed',
      request: { round: 1, vendorName: 'Ajanta Plates', fileUrl: PDF, requirements: 'CTP plates', sheetNumber: sheet.number, machine: { name: 'Heidelberg CD 102' }, products: [{ productName: 'Pantop 40 carton' }] },
      link: { email: 'patelaryan2707+orders-ajantaplates-in@gmail.com', kind: 'vendor', canRespond: true, whyNot: null }, responses: [], review: null,
    });
    const writes = async () => [
      await count('select count(*)::int as n from change_log'), await count('select count(*)::int as n from outbox_events'),
      (await owner.query('select max(updated_at) as at from documents')).rows[0].at?.toISOString(),
      (await owner.query(`select string_agg(coalesce(opened_at::text, '-'), ',' order by created_at) as at from process_step_tokens`)).rows[0].at,
      (await owner.query('select max(updated_at) as at from process_steps')).rows[0].at?.toISOString(),
    ];
    const after = await writes();
    await view(tokenOf(links));
    expect(await writes()).toEqual(after);
    // The CC's first open is recorded on its link; the step stays viewed (one transition)
    await view(tokenOf(links, 'manual'));
    expect(await count(`select count(*)::int as n from change_log where doc_id = $1 and changes @> '[{"to": "viewed"}]'`, [plate.id])).toBe(1);
    expect((await get(plate.id)).rounds[0].links.map((l) => l.openedAt !== null)).toEqual([true, true]);

    expect((await respond(tokenOf(links), { answer: 'ready', message: ' ' })).body.message).toBe('Write a message: what is ready, or what has to change');
    expect((await respond(tokenOf(links), { answer: 'later', message: 'x' })).body.message).toBe('The answer is ready or needs change');
    const res = await respond(tokenOf(links), { answer: 'needs change', message: 'Gripper side unclear: confirm 10 mm', attachmentUrl: 'https://files.example/marked.pdf' });
    expect([res.status, res.body.message, res.body.data.status, res.body.data.responses.map((r: { answer: string }) => r.answer)]).toEqual([200, 'Response sent', 'responded', ['needs_change']]);
    const cc = await respond(tokenOf(links, 'manual'), { answer: 'ready', message: '10 mm confirmed' });
    expect([cc.body.data.status, cc.body.data.responses.map((r: { email: string }) => r.email)]).toEqual(['responded', ['patelaryan2707+orders-ajantaplates-in@gmail.com', 'hetnpatel2004+cc-parthoffset-in@gmail.com']]);
    const step = await get(plate.id);
    expect([step.plateStatus, step.rounds[0].responses.map((r) => [r.answer, r.message, r.attachmentUrl])]).toEqual(['Vendor Response Received', [
      ['needs_change', 'Gripper side unclear: confirm 10 mm', 'https://files.example/marked.pdf'], ['ready', '10 mm confirmed', null],
    ]]);
    expect((await owner.query(`select payload from outbox_events where type = 'PS.response' order by created_at`)).rows.map((r) => [r.payload.answer, r.payload.email, r.payload.notifyInternal]))
      .toEqual([['needs_change', 'patelaryan2707+orders-ajantaplates-in@gmail.com', true], ['ready', 'hetnpatel2004+cc-parthoffset-in@gmail.com', true]]);
    // Rounds, responses and decisions are never changed by the app
    for (const table of ['process_step_responses', 'process_step_rounds', 'process_step_reviews']) {
      expect(await refusal(inT((ctx) => ctx.tx.execute(`update ${table} set tenant_id = tenant_id` as never)))).toMatch(/permission denied/);
    }
    // Done: the vendor sees it, answers no more
    const done = await inT((ctx) => steps().markDone(ctx, plate.id, { note: 'plates received' }));
    expect([done.status, done.plateStatus]).toEqual(['done', 'Done']);
    expect((await view(tokenOf(links))).body.data.link).toMatchObject({ canRespond: false, whyNot: `${plate.number} is done: no more responses` });
    expect([(await respond(tokenOf(links))).status, (await respond(tokenOf(links))).body.message]).toEqual([409, `${plate.number} is done: no more responses`]);
    // A wrong Received taken back: back where the vendor flow stood (answered), as the old team kept the plate status
    expect((await inT((ctx) => steps().undoDone(ctx, plate.id, 'not in yet'))).status).toBe('responded');
  });
});

describe('done, the designer\'s decision, cancel', () => {
  test('a die ordered by phone (no vendor has an email): marked received though never sent, as the old data shows; ready for its job', async () => {
    const b = await fullOrder();
    const sheet = await plan([{ artworkId: b.aw, ups: 6, productionQty: 10000 }]);
    const die = await one(sheet.id, 'die_drawing');
    const done = await inT((ctx) => steps().markDone(ctx, die.id, { note: 'came from Satyam' }));
    expect([done.status, done.plateStatus]).toEqual(['done', 'Done']);
  });

  test('marked done once sent (not a die drawing); a die drawing decided by the designer only after the response; a correction sent again; approved', async () => {
    const b = await fullOrder();
    const sheet = await plan([{ artworkId: b.aw, ups: 6, productionQty: 10000 }]);
    const plate = await one(sheet.id, 'printing_plate');
    // Ordered by phone: received though never sent (owner 2026-11-05: no vendor has an email); taken back, it is pending again
    expect((await inT((ctx) => steps().markDone(ctx, plate.id, { note: 'came by hand' }))).status).toBe('done');
    expect((await inT((ctx) => steps().undoDone(ctx, plate.id, 'wrong job, not in yet'))).status).toBe('pending');
    await send(plate.id);
    expect((await inT((ctx) => steps().markDone(ctx, plate.id, {}))).status).toBe('done');
    // A wrong click taken back, with a reason (owner 2026-11-05)
    expect(await refusal(inT((ctx) => steps().undoDone(ctx, plate.id, '')))).toMatch(/reason/i);
    expect((await inT((ctx) => steps().undoDone(ctx, plate.id, 'came in short, sent back'))).status).toBe('sent');
    expect((await inT((ctx) => steps().markDone(ctx, plate.id, {}))).status).toBe('done');
    // Its link opened by the vendor (not answered): taken back, it is viewed again
    await owner.query(`update process_step_tokens set opened_at = now() where round_id in (select id from process_step_rounds where step_id = $1)`, [plate.id]);
    expect((await inT((ctx) => steps().undoDone(ctx, plate.id, 'not in yet, the vendor is on it'))).status).toBe('viewed');
    expect((await inT((ctx) => steps().markDone(ctx, plate.id, {}))).status).toBe('done');
    expect(await refusal(inT((ctx) => steps().review(ctx, plate.id, { action: 'Approved' })))).toBe(`Only a die drawing is approved by the designer: mark ${plate.number} done instead`);

    const die = await one(sheet.id, 'die_drawing');
    const decide = (input: Record<string, unknown>) => inT((ctx) => steps().review(ctx, die.id, input), 'designer');
    const sent = await inT((ctx) => steps().send(ctx, die.id, { supplierId: t.ajanta, sendToVendor: true, fileUrl: DRIVE, fileName: 'die.cdr', emailRecipients: { sendToManual: true, manualEmail: 'hetnpatel2004+cc-parthoffset-in@gmail.com' } }), 'designer');
    expect(await refusal(decide({ action: 'Approved' }))).toBe(`The designer decides on ${die.number} only after the vendor's response (it is sent)`);
    await respond(tokenOf(sent.links), { answer: 'ready', message: 'Drawing attached', attachmentUrl: 'https://files.example/die-v1.pdf' });
    expect(await refusal(decide({ action: 'Need Corrections' }))).toBe(`A reason is required to ask for corrections on ${die.number}`);
    const corrected = await decide({ action: 'Need Corrections', comments: 'Tuck flap 2 mm longer', fileUrl: 'https://files.example/die-marked.pdf' });
    expect([corrected.status, corrected.plateStatus, corrected.rounds[0].review]).toEqual(['correction_required', 'Need Corrections', expect.objectContaining({ decision: 'correction_required', comments: 'Tuck flap 2 mm longer', decidedBy: t.users.designer.id })]);
    const event = (await owner.query(`select payload from outbox_events where type = 'PS.designer_action'`)).rows[0].payload;
    expect([event.decision, event.comments, event.recipients]).toEqual(['correction_required', 'Tuck flap 2 mm longer', [{ email: 'patelaryan2707+orders-ajantaplates-in@gmail.com', kind: 'vendor' }, { email: 'hetnpatel2004+cc-parthoffset-in@gmail.com', kind: 'manual' }]]);
    // The vendor sees the decision; answers come with the corrected request's new link
    expect((await view(tokenOf(sent.links))).body.data).toMatchObject({ review: { decision: 'correction_required', comments: 'Tuck flap 2 mm longer' }, link: { canRespond: false } });
    expect((await respond(tokenOf(sent.links))).body.message).toBe(`The designer asked for corrections on ${die.number}: the corrected request comes with a new link`);
    // The designer may change the decision on the same round until it is approved (the old team's designer action)
    expect((await decide({ action: 'Rejected', comments: 'Wrong flute too' })).status).toBe('rejected');
    const changed = await decide({ action: 'Need Corrections', comments: 'Tuck flap 2 mm longer' });
    expect([changed.status, changed.rounds[0].review?.decision]).toEqual(['correction_required', 'correction_required']);
    const again = await inT((ctx) => steps().send(ctx, die.id, { sendToVendor: true, fileUrl: 'https://files.example/die-v2.pdf', requirements: 'Tuck flap 2 mm longer' }), 'designer');
    expect([again.step.status, again.step.currentRound, (await view(tokenOf(sent.links))).status]).toEqual(['sent', 2, 404]);
    await respond(tokenOf(again.links), { answer: 'ready', message: 'Corrected' });
    const approved = await decide({ action: 'Approved', comments: 'Go ahead' });
    expect([approved.status, approved.plateStatus, approved.rounds.map((r) => r.review?.decision)]).toEqual(['drawing_approved', 'Approved', ['correction_required', 'approved']]);
    expect(await refusal(send(die.id, { fileUrl: DRIVE }))).toMatch(/drawing approved/);
    expect(await refusal(decide({ action: 'Rejected', comments: 'too late' }))).toBe(`The designer decides on ${die.number} only after the vendor's response (it is drawing approved)`);
  });

  test('a rejected die drawing goes to another vendor; cancel from any open status stops the links; reinstated it is sent again (its links stay withdrawn)', async () => {
    const sheet = await plan([{ artworkId: (await fullOrder()).aw, ups: 6, productionQty: 10000 }]);
    const die = await one(sheet.id, 'die_drawing');
    const first = await send(die.id, { fileUrl: 'https://files.example/die.pdf' });
    await respond(tokenOf(first.links));
    expect(await refusal(inT((ctx) => steps().review(ctx, die.id, { action: 'Rejected', comments: 'no' })))).toBe(`The reason to reject ${die.number} needs at least 5 characters`);
    expect((await inT((ctx) => steps().review(ctx, die.id, { action: 'Rejected', comments: 'Wrong board thickness' }))).status).toBe('rejected');
    const other = await inT((ctx) => app.get(SuppliersService).create(ctx, { name: 'Om Dies', gstRegistrationType: 'unregistered', email: 'patelaryan2707+om-dies-in@gmail.com', roles: ['tooling'] }));
    const second = await send(die.id, { supplierId: other.id, fileUrl: 'https://files.example/die.pdf' });
    expect([second.step.status, second.step.supplier?.name]).toEqual(['sent', 'Om Dies']);
    const cancelled = await cancel(die.id, 'client changed the box');
    expect([cancelled.status, cancelled.rounds[1].links.map((l) => l.revokedReason)]).toEqual(['cancelled', ['cancelled']]);
    expect((await view(tokenOf(second.links))).body).toEqual(NOT_VALID);
    const back = await inT((ctx) => steps().reinstate(ctx, die.id, 'box back to the old design'));
    expect([back.status, back.currentRound, back.rounds[1].links[0].revokedReason]).toEqual(['sent', 2, 'cancelled']);
    expect((await view(tokenOf(second.links))).body).toEqual(NOT_VALID);
    // Sent again from there: a new link
    const third = await send(die.id, { supplierId: other.id, fileUrl: 'https://files.example/die.pdf' });
    expect([third.step.currentRound, (await view(tokenOf(third.links))).status]).toEqual([3, 200]);
    // A draft comes back a draft; one never sent pending
    const plate = await one(sheet.id, 'printing_plate');
    await cancel(plate.id, 'plates not needed');
    expect((await inT((ctx) => steps().reinstate(ctx, plate.id))).status).toBe('pending');
  });
});

describe('the Job Sheet', () => {
  test('steps are shown with their sheet; the sheet stays editable after Move to Process: its cancel cancels the open steps', async () => {
    const b = await fullOrder();
    const sheet = await plan([{ artworkId: b.aw, ups: 6, productionQty: 10000 }]);
    const plate = await one(sheet.id, 'printing_plate');
    await send(plate.id);
    const foils = await one(sheet.id, 'foils');
    await setStatus(b.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, sheet.id, NO_PDF));
    const shown = (await http().get(`/admin/process-steps/by-sheet/${sheet.id}`).set(as('planner'))).body.data;
    expect(shown).toMatchObject({ sheetId: sheet.id, sheetNumber: sheet.number, sheetStatus: 'complete' });
    expect(shown.steps.map((s: { number: string; kind: string; status: string; plateStatus: string; supplierName: string | null }) => [s.number, s.kind, s.status, s.plateStatus, s.supplierName])).toEqual([
      [plate.number, 'printing_plate', 'sent', 'Sent to Vendor', 'Ajanta Plates'], [foils.number, 'foils', 'pending', 'Not Sent', null],
    ]);
    expect(shown.needs.map((n: { kind: string; needed: boolean; open: string[] }) => [n.kind, n.needed, n.open])).toEqual([
      ['printing_plate', true, [plate.number]], ['coating_plate', false, []], ['die_drawing', true, []], ['foils', true, [foils.number]], ['emboss', true, []],
    ]);
    // The sheet is reopened and cancelled with its steps open (owner 2026-12-24, as the old team's): a cancel cancels them,
    // whatever their status (a sent foils step too); a finished one stays
    const o = await fullOrder({ productId: t.product2 });
    const other = await plan([{ artworkId: o.aw, ups: 6, productionQty: 10000 }]);
    const die = await one(other.id, 'die_drawing');
    const otherFoils = await one(other.id, 'foils');
    await send(otherFoils.id, { fileUrl: DRIVE });
    const otherPlate = await one(other.id, 'printing_plate');
    await inT((ctx) => steps().markDone(ctx, otherPlate.id, { note: 'plates in' }));
    await setStatus(o.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, other.id, NO_PDF));
    expect((await inT((ctx) => sheets().reopen(ctx, other.id, 'UPS to change'))).status).toBe('pending');
    expect((await inT((ctx) => sheets().cancel(ctx, other.id, 'job dropped'))).status).toBe('cancelled');
    expect([(await get(die.id)).status, (await get(die.id)).cancelReason, (await get(otherFoils.id)).status, (await get(otherPlate.id)).status])
      .toEqual(['cancelled', `Job Sheet ${other.number} cancelled: job dropped`, 'cancelled', 'done']);
    expect(await refusal(inT((ctx) => steps().reinstate(ctx, die.id)))).toBe(`Can't reinstate ${die.number}: ${other.number} is cancelled`);
    expect(await refusal(make(other.id, 'printing_plate'))).toBe(`${other.number} is cancelled: no process steps are made from it`);
  });
});

describe('reusable tools', () => {
  test('a die received and checked puts its offset die into the Tool master; a repeat order of the product reuses it (at its UPS), or a new one is made after all', async () => {
    const first = await fullOrder({ artworkNumber: 'PNT-40' });
    const sheet = await plan([{ artworkId: first.aw, ups: 6, productionQty: 10000 }]);
    const die = await one(sheet.id, 'die_drawing');
    const register = (id: string, input: Record<string, unknown> = { code: 'OD-101', dieType: 'Flatbed' }, by = 'admin') => inT((ctx) => steps().registerTool(ctx, id, input), by);
    expect(await refusal(register(die.id))).toBe(`${die.number} is pending: its tool is registered once it is done`);
    const sent = await inT((ctx) => steps().send(ctx, die.id, { supplierId: t.ajanta, sendToVendor: true, fileUrl: 'https://files.example/die.pdf' }));
    await respond(tokenOf(sent.links));
    // The drawing approved makes no tool; the die received and checked goes into the Tool master by itself, coded with the step's number
    expect((await inT((ctx) => steps().review(ctx, die.id, { action: 'Approved' }))).toolId).toBeNull();
    const step = await receivedOk(die.id);
    const tool = await inT((ctx) => app.get(ToolsService).get(ctx, step.toolId as string));
    expect(tool).toMatchObject({
      kind: 'offset_die', code: die.number, name: 'Offset Die for Pantop 40 carton', productId: t.product, artworkNumber: 'PNT-40', clientId: t.client, supplierId: t.ajanta, ups: 6,
      sourceStepId: die.id, status: 1,
    });
    expect(step.tool).toMatchObject({ id: tool.id, code: die.number });
    expect(await refusal(register(die.id, { code: 'OD-102' }))).toBe(`${die.number} already has its tool ${die.number}`);

    // A repeat order of the design, at the same UPS: its die drawing reuses OD-101 (no vendor)
    const repeat = await fullOrder({ artworkKind: 'repeat', artworkNumber: 'PNT-40' });
    const sheet2 = await plan([{ artworkId: repeat.aw, ups: 6, productionQty: 10000 }]);
    const reused = await make(sheet2.id, 'die_drawing');
    expect([reused.steps[0].status, reused.steps[0].plateStatus, reused.steps[0].tool?.code, reused.notes]).toEqual(['reused', 'Reused', die.number, [`${reused.steps[0].number}: repeat order, Offset Die ${die.number} reused`]]);
    // Reused is finished: no second die drawing for the sheet is open; the user may still want a new die
    expect(await refusal(send(reused.steps[0].id))).toBe(`Can't send ${reused.steps[0].number}: it is reused`);
    const fresh = await inT((ctx) => steps().makeNew(ctx, reused.steps[0].id, 'old die worn'));
    expect([fresh.status, fresh.toolId]).toEqual(['pending', null]);
    expect((await inT((ctx) => steps().reuse(ctx, fresh.id, { toolId: tool.id, reason: 'die checked, fine' }))).status).toBe('reused');

    // At another UPS the die won't do: a new one, and why
    const repeat2 = await fullOrder({ artworkKind: 'repeat', artworkNumber: 'PNT-40' });
    const sheet3 = await plan([{ artworkId: repeat2.aw, ups: 4, productionQty: 10000 }]);
    const notReused = await make(sheet3.id, 'die_drawing');
    expect([notReused.steps[0].status, notReused.notes]).toEqual(['pending', [`${notReused.steps[0].number}: Repeat order, but ${die.number} has 6 UPS and this prints 4: a new offset die is needed`]]);
    expect(await refusal(inT((ctx) => steps().reuse(ctx, notReused.steps[0].id, { toolId: tool.id })))).toBe(`${die.number} has 6 UPS and ${notReused.steps[0].number} prints 4`);
    // A new order (not a repeat) is never given an old die; an inactive die is never reused
    const fresh2 = await make((await plan([{ artworkId: (await fullOrder({ artworkNumber: 'PNT-40' })).aw, ups: 6, productionQty: 10000 }])).id, 'die_drawing');
    expect([fresh2.steps[0].status, fresh2.notes]).toEqual(['pending', []]);
    await inT((ctx) => app.get(ToolsService).setStatus(ctx, tool.id, 0, 'worn out'));
    const repeat3 = await make((await plan([{ artworkId: (await fullOrder({ artworkKind: 'repeat', artworkNumber: 'PNT-40' })).aw, ups: 6, productionQty: 10000 }])).id, 'die_drawing');
    expect(repeat3.notes).toEqual([`${repeat3.steps[0].number}: Repeat order, but no active offset die is made for Pantop 40 carton yet: a new one is needed`]);
  });

  test('a foils step done registers its block; the repeat order\'s foils reuse it; a step\'s tool is of its kind', async () => {
    const first = await fullOrder({ artworkNumber: 'PNT-40' });
    const foils = await one((await plan([{ artworkId: first.aw, ups: 6, productionQty: 10000 }])).id, 'foils');
    await send(foils.id, { fileUrl: DRIVE });
    // Received: its block goes into the Tool master by itself, coded with the step's number (owner 2026-11-19)
    const received = await receivedOk(foils.id, 'block received');
    const tool = await inT((ctx) => app.get(ToolsService).get(ctx, received.toolId as string));
    expect([tool.kind, tool.code, tool.ups, tool.productId, tool.sourceStepId]).toEqual(['foils_block', foils.number, null, t.product, foils.id]);
    expect(await refusal(inT((ctx) => steps().registerTool(ctx, foils.id, { code: 'FB-7' })))).toBe(`${foils.number} already has its tool ${foils.number}`);
    const repeat = await fullOrder({ artworkKind: 'repeat', artworkNumber: 'PNT-40' });
    const sheet = await plan([{ artworkId: repeat.aw, ups: 2, productionQty: 10000 }]);
    // Reused: a repeat (its side with foils; the side without stays new)
    const reused = await one(sheet.id, 'foils');
    expect([reused.status, reused.tool?.code, reused.details.kind === 'foils' && [reused.details.front.mode, reused.details.back.mode]]).toEqual(['reused', foils.number, ['repeat', 'new']]);
    // A new block after all: new again, recorded
    const again = await inT((ctx) => steps().makeNew(ctx, reused.id, 'block cracked'));
    expect([again.status, again.toolId, again.details.kind === 'foils' && again.details.front.mode]).toEqual(['pending', null, 'new']);
    const logged = (await owner.query(`select changes from change_log where doc_id = $1 and action = 'update' order by seq desc limit 1`, [reused.id])).rows[0].changes;
    expect(logged.map((c: { field: string }) => c.field)).toEqual(['toolId', 'details']);
    const emboss = await one(sheet.id, 'emboss');
    expect(emboss.status).toBe('pending');
    expect(await refusal(inT((ctx) => steps().reuse(ctx, emboss.id, { toolId: tool.id })))).toBe(`${foils.number} is a foils block: ${emboss.number} needs a emboss block`);
    const plate = await one(sheet.id, 'printing_plate');
    expect(await refusal(inT((ctx) => steps().reuse(ctx, plate.id, { toolId: tool.id })))).toBe(`${foils.number} is a foils block: ${plate.number} needs a printing plate`);
  });

  test('a printing plate received goes into the Tool master by itself (owner 2026-11-19); taken back it leaves use, received again it is back; a repeat order reuses it; an older sheet\'s shared plate too, for its first product', async () => {
    const first = await fullOrder({ artworkNumber: 'PNT-41' });
    const plate = await one((await plan([{ artworkId: first.aw, ups: 6, productionQty: 10000 }])).id, 'printing_plate');
    const done = await receivedOk(plate.id, 'plates received');
    const tool = await inT((ctx) => app.get(ToolsService).get(ctx, done.toolId as string));
    expect([tool.kind, tool.code, tool.ups, tool.productId, tool.artworkNumber, tool.status]).toEqual(['printing_plate', plate.number, 6, t.product, 'PNT-41', 1]);
    // A wrong Received taken back: its plate leaves use; received again: the same plate, active
    const back = await inT((ctx) => steps().undoDone(ctx, plate.id, 'wrong job, not in yet'));
    expect([back.status, back.toolId]).toEqual(['pending', null]);
    expect((await inT((ctx) => app.get(ToolsService).get(ctx, tool.id))).status).toBe(0);
    const again = await receivedOk(plate.id);
    expect([again.toolId, (await inT((ctx) => app.get(ToolsService).get(ctx, tool.id))).status]).toEqual([tool.id, 1]);
    // A repeat order of the design at the same UPS reuses the plate (no vendor); then its Received can't be taken back
    const repeat = await fullOrder({ artworkKind: 'repeat', artworkNumber: 'PNT-41' });
    const reused = await make((await plan([{ artworkId: repeat.aw, ups: 6, productionQty: 10000 }])).id, 'printing_plate');
    expect([reused.steps[0].status, reused.steps[0].tool?.code]).toEqual(['reused', plate.number]);
    expect(await refusal(inT((ctx) => steps().undoDone(ctx, plate.id, 'checking the undo')))).toBe(`Can't take back ${plate.number}: its tool ${plate.number} is reused by another step`);

    // An older sheet with a second product on it (before one product a Job Sheet, 2026-12-02): its plate goes into the
    // Tool master too, the first product's (the order its work order makes), the other named
    const a = await order({ artworkNumber: 'PNT-77' });
    const ganged = await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }]);
    const b = await order({ productId: t.product2, quantity: 5000 });
    const [row] = (await owner.query('select * from job_sheet_rows where sheet_id = $1', [ganged.id])).rows;
    const cols = Object.keys(row).filter((c) => c !== 'id');
    const vals = cols.map((c) => ({ line_no: 2, order_id: b.order.id, sob_id: b.sobId, artwork_id: b.aw, ups: 2, production_qty: 5000 } as Record<string, unknown>)[c] ?? row[c]);
    await owner.query(`insert into job_sheet_rows (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, vals);
    const shared = await one(ganged.id, 'printing_plate');
    const got = await receivedOk(shared.id, 'plates received');
    const sharedTool = await inT((ctx) => app.get(ToolsService).get(ctx, got.toolId as string));
    expect([sharedTool.code, sharedTool.productId, sharedTool.ups, sharedTool.remark]).toEqual([shared.number, t.product, 6, `Shared on ${ganged.number} with Pantop 20 carton`]);
  });
});

describe('the foils and emboss team: drafts and modes (owner decision 2026-10-31)', () => {
  /** An order foiled on both sides and embossed */
  const bothSides = (input: Partial<OrderInput> = {}) => order(input, {
    processSide: 'both', front: { colors: cmyk, foils: true, foilsDetails: ['Gold'] }, back: { colors: { k: true }, foils: true, foilsDetails: ['Silver'] }, emboss: true,
  });
  const patch = (id: string, body: object, who = 'admin') => http().patch(`/admin/process-steps/${id}`).set(as(who)).send(body);
  const statusLog = async (id: string) => (await owner.query(`select changes from change_log where doc_id = $1 and action = 'transition' order by seq`, [id])).rows
    .flatMap((r) => r.changes.filter((c: { field: string }) => c.field === 'status').map((c: { from: string; to: string }) => `${c.from} → ${c.to}`));

  test('saved as a draft (not sent) with the team\'s mode, front and back; a Job Sheet save keeps both; sent, reused or cancelled from the draft', async () => {
    const o = await bothSides();
    const sheet = await plan([{ artworkId: o.aw, ups: 6, productionQty: 10000 }]);
    const foils = await one(sheet.id, 'foils');
    const emboss = await one(sheet.id, 'emboss');

    // The foils team's save, as the current app's (foilsStatus draft, modeFront repeat): status draft, not sent
    const saved = await patch(foils.id, { details: { front: { description: 'Gold foil on logo', mode: 'repeat' } }, draft: true });
    expect([saved.status, saved.body.message]).toEqual([200, 'Process step updated']);
    expect(saved.body.data).toMatchObject({
      status: 'draft', plateStatus: 'Not Sent', currentRound: 0,
      details: { kind: 'foils', front: { on: true, colours: ['Gold'], description: 'Gold foil on logo', mode: 'repeat' }, back: { on: true, colours: ['Silver'], description: null, mode: 'new' } },
    });
    expect(await statusLog(foils.id)).toEqual(['pending → draft']);
    // Saved again as a draft: still one draft, nothing more in its history but the edit
    const again = await patch(foils.id, { details: { back: { description: 'Silver on the flap' } }, draft: true });
    expect([again.body.data.status, again.body.data.details.back.description]).toEqual(['draft', 'Silver on the flap']);
    expect(await statusLog(foils.id)).toEqual(['pending → draft']);

    // The Job Sheet saved (its notes, machine, wastage; its rows again): the team's draft, entries and modes stay
    const rowOf = async (id: string) => (await owner.query('select p.details, p.tool_id, d.status from process_steps p join documents d on d.id = p.id where p.id = $1', [id])).rows[0];
    const before = await rowOf(foils.id);
    await inT((ctx) => sheets().update(ctx, sheet.id, { notes: 'night shift', machineName: 'Komori LS 40', wastage: 200 }));
    await inT((ctx) => sheets().update(ctx, sheet.id, { rows: [{ artworkId: o.aw, ups: 6, productionQty: 9000 }] }));
    expect(await rowOf(foils.id)).toEqual(before);
    expect(before).toMatchObject({ status: 'draft', details: { front: { mode: 'repeat', description: 'Gold foil on logo' } } });

    // Emboss: its one mode; repeat with no block registered: the block it would reuse is said (none yet, and why)
    const embossRepeat = await patch(emboss.id, { details: { description: 'Blind emboss on brand name', mode: 'repeat' } });
    expect(embossRepeat.body.data).toMatchObject({
      status: 'pending', details: { kind: 'emboss', description: 'Blind emboss on brand name', mode: 'repeat' },
      toolToReuse: { tool: null, why: 'No active emboss block is registered for Pantop 40 carton: register the one made before (tool master), or set the mode to new' },
    });
    // A repeat is reused, not sent; the block registered, it is the one to reuse, and the reuse makes it reused
    expect(await refusal(send(emboss.id, { fileUrl: DRIVE }))).toBe(`${emboss.number} is a repeat: its block is reused, not made. Choose the block (reuse), or set the mode to new to send it to a vendor`);
    const block = await inT((ctx) => app.get(ToolsService).create(ctx, { kind: 'emboss_block', code: 'EB-3', name: 'Emboss block for Pantop 40 carton', productId: t.product, ups: 6 }));
    expect((await get(emboss.id)).toolToReuse).toEqual({ tool: { id: block.id, code: 'EB-3', ups: 6 }, why: null });
    const reused = await inT((ctx) => steps().reuse(ctx, emboss.id, { toolId: block.id }));
    expect([reused.status, reused.tool?.code, reused.details, reused.toolToReuse]).toEqual(['reused', 'EB-3', { kind: 'emboss', description: 'Blind emboss on brand name', mode: 'repeat' }, null]);

    // Foils: both sides repeat is a repeat (not sent); a side new again: its block is made, sent from the draft
    await patch(foils.id, { details: { back: { mode: 'repeat' } } });
    expect(await refusal(send(foils.id, { fileUrl: DRIVE }))).toMatch(/is a repeat: its block is reused, not made/);
    expect((await get(foils.id)).toolToReuse).toEqual({ tool: null, why: 'No active foils block is registered for Pantop 40 carton: register the one made before (tool master), or set the mode to new' });
    await patch(foils.id, { details: { back: { mode: 'new' } } });
    const sent = await send(foils.id, { fileUrl: DRIVE });
    expect([sent.step.status, sent.step.toolToReuse]).toEqual(['sent', null]);
    expect(await statusLog(foils.id)).toEqual(['pending → draft', 'draft → sent']);
    // Once sent: its mode stays, and it is not a draft again
    expect((await patch(foils.id, { details: { back: { mode: 'repeat' } } })).body).toEqual({ status: false, message: `${foils.number} is sent: its mode (new or repeat) is set before it is sent` });
    expect((await patch(foils.id, { draft: true })).body).toEqual({ status: false, message: `Can't save as a draft ${foils.number}: it is sent` });
    // Its description still may change
    expect((await patch(foils.id, { details: { back: { description: 'Silver, matt' } } })).body.data.details.back).toMatchObject({ description: 'Silver, matt', mode: 'new' });
  });

  test('only foils and emboss are drafts; a mode is new or repeat, only on a side with foils; a draft cancelled, or by its ArtWork leaving the sheet; a step saved before has new / auto', async () => {
    const o = await fullOrder();
    const sheet = await plan([{ artworkId: o.aw, ups: 6, productionQty: 10000 }]);
    const plate = await one(sheet.id, 'printing_plate');
    const foils = await one(sheet.id, 'foils');
    expect((await patch(plate.id, { draft: true })).body).toEqual({ status: false, message: `Only a foils or emboss step is saved as a draft: ${plate.number} is a printing plate step` });
    expect((await patch(foils.id, { draft: false })).body).toEqual({ status: false, message: 'draft: true saves the step as a draft (else leave it out)' });
    expect((await patch(foils.id, { details: { front: { mode: 'old' } } })).body.message).toBe('The front foils mode is new or repeat');
    // Only the front has foils: the back has no block to make or reuse
    expect((await patch(foils.id, { details: { back: { mode: 'repeat' } } })).body.message).toBe('The back side has no foils: only a side with foils is new or repeat');
    expect((await patch(foils.id, { details: { back: { mode: 'new' } } })).status).toBe(200);
    // The front's foils taken off with its mode: new again
    await patch(foils.id, { details: { front: { mode: 'repeat' }, back: { on: true, colours: ['Silver'] } } });
    const off = await patch(foils.id, { details: { front: { on: false } } });
    expect([off.body.data.details.front, off.body.data.details.back.mode]).toEqual([{ on: false, colours: [], description: null, mode: 'new' }, 'new']);
    // Nothing given changes nothing (no draft, no history)
    const changes = await count('select count(*)::int as n from change_log where doc_id = $1', [foils.id]);
    expect((await patch(foils.id, {})).body.data.status).toBe('pending');
    expect(await count('select count(*)::int as n from change_log where doc_id = $1', [foils.id])).toBe(changes);

    // A draft is open: cancelled with a reason; an ArtWork taken off the sheet cancels its draft
    await patch(foils.id, { draft: true });
    expect((await cancel(foils.id, 'block not needed')).status).toBe('cancelled');
    const second = await one(sheet.id, 'foils');
    await patch(second.id, { draft: true });
    const other = await order({ productId: t.product2 });
    await inT((ctx) => sheets().update(ctx, sheet.id, { rows: [{ artworkId: other.aw, ups: 4, productionQty: 10000 }] }));
    expect(await get(second.id)).toMatchObject({ status: 'cancelled', cancelReason: `Artwork removed from Job Sheet ${sheet.number}` });

    // A draft thrown away (the Draft tab's Cancel, owner decision 2026-11-02: the current app's draft cancel reverts to
    // pending): pending again, the vendor off, its details as a new step's, the designer kept, the reason in its history
    const third = await one((await plan([{ artworkId: (await fullOrder()).aw, ups: 6, productionQty: 10000 }])).id, 'foils');
    const fresh = await get(third.id);
    await patch(third.id, { supplierId: t.ajanta, designerId: t.users.admin.id, details: { front: { description: 'Gold foil on logo', mode: 'repeat' } }, draft: true });
    expect(await get(third.id)).toMatchObject({ status: 'draft', supplier: { name: 'Ajanta Plates' }, details: { front: { mode: 'repeat' } } });
    expect(await refusal(inT((ctx) => steps().discardDraft(ctx, third.id, '')))).toBe(`A reason is required to throw away the draft of ${third.number}`);
    expect((await get(third.id)).status).toBe('draft');
    const thrown = await http().post(`/admin/process-steps/${third.id}/discard-draft`).set(as('admin')).send({ reason: 'wrong job card' });
    expect([thrown.status, thrown.body.message]).toEqual([201, 'Draft thrown away']);
    expect(thrown.body.data).toMatchObject({ status: 'pending', supplier: null, details: fresh.details });
    expect((await owner.query('select designer_id from process_steps where id = $1', [third.id])).rows[0].designer_id).toBe(t.users.admin.id);
    expect(await statusLog(third.id)).toEqual(['pending → draft', 'draft → pending']);
    expect(await count(`select count(*)::int as n from change_log where doc_id = $1 and action = 'transition' and reason = 'wrong job card'`, [third.id])).toBe(1);
    // Only a draft is thrown away
    expect(await refusal(inT((ctx) => steps().discardDraft(ctx, third.id, 'once more')))).toMatch(/^Can't throw away the draft of/);
    // The current screens' Draft tab Cancel (PUT with status 3) throws the draft away; on a pending step it still cancels
    const screens = (body: object) => http().put(`/compat/admin/foils/${legacyId(third.id)}`).set(as('admin')).send(body);
    await patch(third.id, { draft: true });
    expect((await screens({ status: 3, editReasons: 'redo the block', cancelReason: 'redo the block' })).status).toBe(200);
    expect((await get(third.id)).status).toBe('pending');
    expect((await screens({ status: 3, editReasons: 'block not needed', cancelReason: 'block not needed' })).status).toBe(200);
    expect(await get(third.id)).toMatchObject({ status: 'cancelled', cancelReason: 'block not needed' });

    // A step saved before the modes and the die drawing's type: read as new and auto
    const old = await one((await plan([{ artworkId: (await fullOrder({ productId: t.product3 })).aw, ups: 6, productionQty: 10000 }])).id, 'foils');
    await owner.query(`update process_steps set details = jsonb_set(jsonb_set(details, '{front}', (details->'front') - 'mode'), '{back}', (details->'back') - 'mode') where id = $1`, [old.id]);
    expect((await get(old.id)).details).toMatchObject({ front: { mode: 'new' }, back: { mode: 'new' } });
  });

  test('a die drawing\'s type: auto unless said, manual on create or edit; returned on its page and in its list; only a die drawing has one', async () => {
    const o = await fullOrder();
    const sheet = await plan([{ artworkId: o.aw, ups: 6, productionQty: 10000 }]);
    const made = (body: object) => http().post('/admin/process-steps').set(as('designer')).send({ jobSheetId: sheet.id, ...body });
    expect((await made({ kind: 'die_drawing', drawingType: 'robot' })).body).toEqual({ status: false, message: 'The die drawing\'s type is auto, manual or repeat' });
    expect((await http().post('/admin/process-steps').set(as('admin')).send({ jobSheetId: sheet.id, kind: 'foils', drawingType: 'manual' })).body).toEqual({ status: false, message: 'Only a die drawing has a type (auto or manual)' });
    const manual = await made({ kind: 'die-drawing', drawingType: 'Manual' });
    expect([manual.status, manual.body.data.steps[0].details]).toEqual([201, { kind: 'die_drawing', reference: null, revisions: [], drawingType: 'manual' }]);
    const id = manual.body.data.steps[0].id;
    // Edited (recorded), and refused when not one of the two
    const edited = await http().patch(`/admin/process-steps/${id}`).set(as('designer')).send({ details: { drawingType: 'auto', reference: 'DD-77' }, reason: 'made from the box style' });
    expect(edited.body.data.details).toEqual({ kind: 'die_drawing', reference: 'DD-77', revisions: [], drawingType: 'auto' });
    const logged = (await owner.query(`select changes, reason from change_log where doc_id = $1 and action = 'update'`, [id])).rows[0];
    expect([logged.reason, logged.changes[0].from.drawingType, logged.changes[0].to.drawingType]).toEqual(['made from the box style', 'manual', 'auto']);
    expect((await http().patch(`/admin/process-steps/${id}`).set(as('designer')).send({ details: { drawingType: 'cad' } })).body.message).toBe('The die drawing\'s type is auto, manual or repeat');
    await http().patch(`/admin/process-steps/${id}`).set(as('designer')).send({ details: { drawingType: 'manual' } });
    // Its page and its list (the report's Type)
    expect((await http().get(`/admin/process-steps/${id}`).set(as('designer'))).body.data.details.drawingType).toBe('manual');
    expect((await http().get('/admin/process-steps?kind=die_drawing').set(as('designer'))).body.data.data.map((r: { id: string; drawingType: string }) => [r.id, r.drawingType])).toEqual([[id, 'manual']]);
    // Made from the sheet without saying: auto (the current app's send to process approval)
    await cancel(id, 'made by mistake');
    expect((await one(sheet.id, 'die_drawing')).details).toMatchObject({ drawingType: 'auto' });
  });
});

describe('a step names its sheet\'s artwork, SOB and order (one product a sheet since 2026-12-02)', () => {
  test('its page, every round sent, its event and its list name the artwork, its SOB and order; the list\'s rule is the steps\' rule, for every kind', async () => {
    // B prints both sides, foils, die cut and embossed
    const b = await order({ productId: t.product2, poNo: 'PO-B' }, {
      processSide: 'both', front: { colors: cmyk, foils: true, foilsDetails: ['Gold'] }, back: { colors: { k: true } }, dieCut: true, emboss: true,
    });
    const sheet = await plan([{ artworkId: b.aw, ups: 2, productionQty: 10000 }]);
    const kinds = ['printing_plate', 'die_drawing', 'foils', 'emboss'];
    const made = new Map<string, Awaited<ReturnType<typeof get>>[]>();
    for (const kind of kinds) made.set(kind, (await make(sheet.id, kind)).steps);
    const named = (kind: string) => (made.get(kind) ?? []).map((s) => s.rows.map((r) => r.artworkNumber));
    expect(kinds.map((k) => [k, named(k)])).toEqual(kinds.map((k) => [k, [[b.awNumber]]]));
    // The list names the same, for every kind (its SQL is the steps' rule), and their SOBs and orders
    const list = (await http().get(`/admin/process-steps?jobSheetId=${sheet.id}&limit=50`).set(as('admin'))).body.data.data as { id: string; artworkNumbers: string[]; sobNumbers: string[]; orderNumbers: string[]; poNumbers: string[] }[];
    for (const kind of kinds) {
      for (const step of made.get(kind) ?? []) {
        const row = list.find((r) => r.id === step.id);
        expect(row?.artworkNumbers, `${kind} ${step.number}`).toEqual(step.rows.map((r) => r.artworkNumber));
        expect(row?.sobNumbers, `${kind} ${step.number}`).toEqual(step.rows.map((r) => r.sobNumber));
        expect(row?.orderNumbers, `${kind} ${step.number}`).toEqual(step.rows.map((r) => r.orderNumber));
      }
    }
    const die = (made.get('die_drawing') ?? [])[0];
    expect(list.find((r) => r.id === die.id)?.poNumbers).toEqual(['PO-B']);
    // Sent: the round and its event name it
    const sent = await send(die.id, { fileUrl: 'https://files.example/die.pdf' });
    expect(sent.step.rounds[0].snapshot.rows.map((r: { artworkNumber: string }) => r.artworkNumber)).toEqual([b.awNumber]);
    const event = (await owner.query(`select payload from outbox_events where type = 'PS.send_link' and doc_id = $1`, [die.id])).rows[0].payload;
    expect([event.sobNumbers, event.products]).toEqual([die.rows.map((r) => r.sobNumber), ['Pantop 20 carton']]);
    expect(die.rows.map((r) => r.orderNumber)).toEqual([b.order.number]);
  });
});

describe('API and rights', () => {
  test('each kind under its own rights for the sheet\'s plant; cancel needs _delete; the tool its kind\'s create right; the sheet\'s readers see its steps; the vendor\'s page needs no sign-in', async () => {
    const b = await fullOrder();
    const sheet = await plan([{ artworkId: b.aw, ups: 6, productionQty: 10000 }]);
    const atVapi = await fullOrder({ plantId: t.vapi, productId: t.product2 });
    const vapiSheet = await plan([{ artworkId: atVapi.aw, ups: 6, productionQty: 10000 }], { plantId: t.vapi });
    const made = await http().post('/admin/process-steps').set(as('plates')).send({ jobSheetId: sheet.id, processType: 'printing-plate' });
    expect([made.status, made.body.message, made.body.data.steps[0].kind]).toEqual([201, 'Process step made', 'printing_plate']);
    const id = made.body.data.steps[0].id;
    const vapi = await http().post('/admin/process-steps').set(as('plates')).send({ jobSheetId: vapiSheet.id, kind: 'printing_plate' });
    expect([vapi.status, vapi.body.message]).toEqual([403, 'You do not have the right to make printing plate steps here for this company / plant (printingPlate_create)']);
    expect((await http().post('/admin/process-steps').set(as('plates')).send({ jobSheetId: sheet.id, kind: 'die_drawing' })).status).toBe(403);
    const sent = await http().post(`/admin/process-steps/${id}/send`).set(as('plates')).send({ supplierId: t.ajanta, emailRecipients: { sendToVendor: true }, plateFileUrl: PDF });
    expect([sent.status, sent.body.message, sent.body.data.step.status, sent.body.data.links.length]).toEqual([201, 'Sent to the vendor', 'sent', 1]);
    expect((await http().get(`/admin/process-steps?kind=printing_plate`).set(as('plates'))).body.data.data.map((s: { id: string; plateStatus: string }) => [s.id, s.plateStatus])).toEqual([[id, 'Sent to Vendor']]);
    expect((await http().get('/admin/process-steps?kind=foils').set(as('plates'))).status).toBe(403);
    // The designer's die drawing: made, but not cancelled (no dieDrawing_delete), its tool not registered without offsetDie_create
    const die = await http().post('/admin/process-steps').set(as('designer')).send({ jobSheetId: sheet.id, kind: 'die-drawing' });
    expect(die.status).toBe(201);
    const dieId = die.body.data.steps[0].id;
    expect((await http().get('/admin/process-steps').set(as('designer'))).body.data.data.map((s: { kind: string }) => s.kind)).toEqual(['die_drawing']);
    expect((await http().get(`/admin/process-steps/${id}`).set(as('designer'))).status).toBe(403);
    expect((await http().post(`/admin/process-steps/${dieId}/cancel`).set(as('designer')).send({ reason: 'not needed' })).status).toBe(403);
    expect((await http().post(`/admin/process-steps/${id}/cancel`).set(as('plates')).send({ reason: 'not needed' })).body.data.status).toBe('cancelled');
    expect((await http().post(`/admin/process-steps/${id}/reinstate`).set(as('plates')).send({})).body.data.status).toBe('sent');
    await setStatus(dieId, 'approved');
    const reg = await http().post(`/admin/process-steps/${dieId}/register-tool`).set(as('designer')).send({ code: 'OD-1' });
    expect([reg.status, reg.body.message]).toEqual([403, 'You do not have the right to do this (offsetDie_create)']);
    expect((await http().post(`/admin/process-steps/${dieId}/register-tool`).set(as('admin')).send({ code: 'OD-1' })).body.data.tool.code).toBe('OD-1');
    // The planner sees the sheet's steps with the sheet, not each step; nothing at Vapi
    expect((await http().get(`/admin/process-steps/by-sheet/${sheet.id}`).set(as('planner'))).body.data.steps).toHaveLength(2);
    expect((await http().get(`/admin/process-steps/by-sheet/${vapiSheet.id}`).set(as('planner'))).status).toBe(403);
    expect((await http().get(`/admin/process-steps/${dieId}`).set(as('planner'))).status).toBe(403);
    const dieFlow = await http().get(`/admin/process-steps/${dieId}/flow`).set(as('designer'));
    expect(dieFlow.body.data.map((f: { docType: string; relation: string; depth: number }) => [f.docType, f.relation, f.depth])).toContainEqual(['JS', 'processed_as', -1]);
    // audit_read for the whole tenant opens a step's own flow route too, as the core's (owner decision 2026-10-31); for
    // one plant only it does not, nor the planner's sheet rights; a step that is not there: not found
    const audited = await http().get(`/admin/process-steps/${dieId}/flow`).set(as('auditor'));
    expect([audited.status, audited.body.data]).toEqual([200, dieFlow.body.data]);
    expect((await http().get(`/admin/process-steps/${id}/flow`).set(as('auditor'))).status).toBe(200);
    const notWhole = await http().get(`/admin/process-steps/${dieId}/flow`).set(as('plantAuditor'));
    expect([notWhole.status, notWhole.body.message]).toEqual([403, expect.stringMatching(/^You do not have the right to work on PS-\d{4}-\d{4} for this company \/ plant \(dieDrawing_read\)$/)]);
    expect((await http().get(`/admin/process-steps/${dieId}/flow`).set(as('planner'))).status).toBe(403);
    expect((await http().get('/admin/process-steps/7b0e2f0c-1111-4222-8333-944455556666/flow').set(as('auditor'))).body).toEqual({ status: false, message: 'Process step not found' });
    // The auditor reads only the flow: not the step itself, nor the list
    expect((await http().get(`/admin/process-steps/${dieId}`).set(as('auditor'))).status).toBe(403);
    // A step's change history and flow in the core: its own kind's readers only (a die drawing's designer, not the plate's)
    const plateNo = made.body.data.steps[0].number;
    const history = await http().get(`/admin/documents/${dieId}/changes`).set(as('designer'));
    expect([history.status, history.body.data[0].action]).toEqual([200, 'create']);
    expect((await http().get(`/admin/documents/${id}/changes`).set(as('plates'))).status).toBe(200);
    const notHers = await http().get(`/admin/documents/${id}/changes`).set(as('designer'));
    expect([notHers.status, notHers.body.message]).toEqual([403, `You do not have the right to see the change history of ${plateNo} for this company / plant (printingPlate_read)`]);
    expect((await http().get(`/admin/documents/${dieId}/changes`).set(as('plates'))).status).toBe(403);
    expect((await http().get(`/admin/documents/${dieId}/changes`).set(as('planner'))).status).toBe(403);
    expect((await http().get(`/admin/documents/${dieId}/flow`).set(as('designer'))).status).toBe(200);
    expect((await http().get(`/admin/documents/${dieId}/flow`).set(as('plates'))).body.message).toMatch(/^You do not have the right to see the document flow of PS-\d{4}-\d{4} for this company \/ plant \(dieDrawing_read\)$/);
    // The vendor's page: no sign-in
    const token = (sent.body.data.links[0].linkPath as string).split('/').at(-1) as string;
    expect((await http().get(`/api/public/process-step/parth/${token}`)).status).toBe(404);
    const resent = await http().post(`/admin/process-steps/${id}/send`).set(as('plates')).send({ supplierId: t.ajanta, sendToVendor: true, fileUrl: PDF });
    const fresh = (resent.body.data.links[0].linkPath as string).split('/').at(-1) as string;
    expect([(await http().get(`/api/public/process-step/parth/${fresh}`)).status, (await respond(fresh)).status]).toEqual([200, 200]);
    expect((await http().get(`/admin/process-steps/by-sheet/${sheet.id}`)).status).toBe(401);
  });

  test("a step's message log, its vendor emails (owner decision 2026-10-31): its kind's readers at its plant, read only; not another kind's, the sheet's or another plant's readers", async () => {
    const plate = await one((await plan([{ artworkId: (await order()).aw, ups: 4, productionQty: 10000 }])).id, 'printing_plate');
    await send(plate.id, { emailRecipients: { sendToVendor: true, sendToManual: true, manualEmail: 'hetnpatel2004+cc-parthoffset-in@gmail.com' } });
    await app.get(EventDispatcher).drain();
    const messages = async () => count('select count(*)::int as n from outbound_messages where doc_id = $1', [plate.id]);
    const before = await messages();
    expect(before).toBe(2);
    const log = await http().get(`/admin/documents/${plate.id}/messages`).set(as('plates'));
    expect([log.status, log.body.data.data.map((m: { purpose: string; recipient: string; recipientKind: string }) => [m.purpose, m.recipient, m.recipientKind]).sort()]).toEqual([200, [
      ['process_step_link', 'hetnpatel2004+cc-parthoffset-in@gmail.com', 'manual'], ['process_step_link', 'patelaryan2707+orders-ajantaplates-in@gmail.com', 'vendor'],
    ]]);
    // Reading never writes, and nothing is written to it from here
    expect(await messages()).toBe(before);
    expect((await http().post(`/admin/documents/${plate.id}/messages`).set(as('plates')).send({})).status).toBe(404);
    // Another kind's reader (the die designer), the sheet's readers: refused
    for (const name of ['designer', 'planner']) {
      const res = await http().get(`/admin/documents/${plate.id}/messages`).set(as(name));
      expect([name, res.status, res.body.message]).toEqual([name, 403, `You do not have the right to see ${plate.number} for this company / plant (printingPlate_read)`]);
    }
    // A plate at Vapi: not the Ahmedabad plate maker's
    const atVapi = await one((await plan([{ artworkId: (await order({ plantId: t.vapi, productId: t.product2 })).aw, ups: 4, productionQty: 10000 }], { plantId: t.vapi })).id, 'printing_plate');
    expect((await http().get(`/admin/documents/${atVapi.id}/messages`).set(as('plates'))).status).toBe(403);
    // Files stay the file types' (MR, RFQ, PO, GRN)
    expect((await http().get(`/admin/documents/${plate.id}/files`).set(as('plates'))).body.message).toBe('Files are kept only for MR, PRQ, RFQ, PO, GRN, JS, AW, CPO, DSP, WO');
  });

  test('the link\'s days come from the company\'s setting', async () => {
    await inT((ctx) => app.get(SettingsService).set(ctx, 'process_steps.link_valid_days', 3, { companyId: t.companyId }));
    const plate = await one((await plan([{ artworkId: (await order()).aw, ups: 4, productionQty: 10000 }])).id, 'printing_plate');
    const { links } = await send(plate.id);
    const days = (Date.parse(links[0].expiresAt) - Date.now()) / 864e5;
    expect(days).toBeGreaterThan(2.99);
    expect(days).toBeLessThan(3.01);
  });
});

describe('Process Approval made to work as the old team\'s (owner 2026-12-24: "make that perfect working")', () => {
  const screen = (path: string) => ({
    put: (id: string, body: object, who = 'admin') => http().put(`/compat/admin/${path}/${legacyId(id)}`).set(as(who)).send(body),
    get: (id: string) => http().get(`/compat/admin/${path}/${legacyId(id)}`).set(as('admin')),
    list: (filter: object, status = '1') => http().get(`/compat/admin/${path}?status=${status}&page=1&limit=50&filter=${encodeURIComponent(JSON.stringify(filter))}`).set(as('admin')),
  });
  const embossOrder = (input: Partial<OrderInput> = {}) => order(input, { front: { colors: cmyk }, emboss: true });

  test('several Job Sheets\' emboss steps in one entry: the others follow its vendor, draft and Complete; the tabs show only its first step; its draft thrown away breaks it up', async () => {
    const emboss = screen('emboss');
    const made = [];
    for (const product of [t.product, t.product2, t.product3]) {
      const o = await embossOrder({ productId: product });
      made.push(await one((await plan([{ artworkId: o.aw, ups: 4, productionQty: 10000 }])).id, 'emboss'));
    }
    const [main, second, third] = made;
    // The form's save of a new entry: the first record with the others chosen (selectedEmbossIds), as a draft
    const saved = await emboss.put(main.id, { embossStatus: 'draft', vendorName: legacyId(t.ajanta), selectedEmbossIds: [legacyId(main.id), legacyId(second.id), legacyId(third.id)], mode: 'new' });
    expect([saved.status, saved.body.data.embossStatus, saved.body.data.selectedEmbossIds.map((s: { number: string }) => s.number), saved.body.data.jobCardNos.length])
      .toEqual([200, 'draft', [main.number, second.number, third.number], 3]);
    // Then each other record as the form sends it (draft_child): it follows its entry
    expect((await emboss.put(second.id, { embossStatus: 'draft_child', reference: '250610-B' })).status).toBe(200);
    const child = (await emboss.get(second.id)).body.data;
    expect([child.embossStatus, child.vendorName?.vendorName, child.reference, child.isEntryMember]).toEqual(['draft_child', 'Ajanta Plates', '250610-B', true]);
    // The Draft tab shows the entry once (its first step); Pending none of them
    const tab = async (embossStatus: string) => (await emboss.list({ $and: [{ embossStatus }, { status: 1 }] })).body.data.data.map((r: { number: string }) => r.number);
    expect([await tab('draft'), await tab('pending')]).toEqual([[main.number], []]);
    // Another entry can't take one of these; a step on its own can't be sent alone from inside the entry
    expect(await refusal(inT((ctx) => steps().setGroup(ctx, third.id, [second.id])))).toBe(`${second.number} is already in another entry`);
    expect(await refusal(send(second.id, { fileUrl: DRIVE }))).toBe(`${second.number} goes with its entry: send the entry's first step`);
    // Sent: still a draft on the screens (the old team's send changes only the plate status), the others too
    await send(main.id, { fileUrl: DRIVE });
    expect([(await emboss.get(main.id)).body.data.embossStatus, (await emboss.get(main.id)).body.data.plateStatus, await tab('draft'), await tab('complete')])
      .toEqual(['draft', 'Sent to Vendor', [main.number], []]);
    // A sent emboss step is not cancelled (the old team's "completed or sent records cannot be cancelled")
    expect(await refusal(cancel(main.id))).toBe(`${main.number} is sent: a emboss step is cancelled only before it is sent`);
    // Complete on the form: the entry is done, every step of it, each with its block in the Tool master
    expect((await emboss.put(main.id, { embossStatus: 'complete' })).body.data.embossStatus).toBe('complete');
    expect([(await get(second.id)).status, (await get(third.id)).status, (await emboss.get(third.id)).body.data.embossStatus]).toEqual(['done', 'done', 'complete_child']);
    expect([await tab('complete'), await tab('complete_child')]).toEqual([[main.number], [second.number, third.number].sort().reverse()].map((x) => x));
    // Taken back: the others with it
    expect((await inT((ctx) => steps().undoDone(ctx, main.id, 'block came in broken'))).status).toBe('sent');
    expect((await get(second.id)).status).toBe('draft');
    expect(await refusal(inT((ctx) => steps().undoDone(ctx, second.id, 'block came in broken')))).toBe(`Can't take back the receipt of ${second.number}: it is draft`);

    // A new entry thrown away (the Draft tab's Cancel): every step pending again, on its own
    const others = [];
    for (const product of [t.product, t.product2]) {
      const o = await embossOrder({ productId: product });
      others.push(await one((await plan([{ artworkId: o.aw, ups: 4, productionQty: 10000 }])).id, 'emboss'));
    }
    await emboss.put(others[0].id, { embossStatus: 'draft', selectedEmbossIds: [legacyId(others[0].id), legacyId(others[1].id)] });
    expect((await get(others[1].id)).status).toBe('draft');
    expect((await emboss.put(others[0].id, { status: 3, cancelReason: 'wrong blocks put together' })).status).toBe(200);
    expect([(await get(others[0].id)).status, (await get(others[1].id)).status, (await get(others[0].id)).groupId, (await get(others[1].id)).groupId]).toEqual(['pending', 'pending', null, null]);
  });

  test('Complete on a foils form finishes it; a die drawing\'s Repeat (its reference) is kept, never sent, received as it is; a foils / emboss reference is kept', async () => {
    const b = await fullOrder();
    const sheet = await plan([{ artworkId: b.aw, ups: 6, productionQty: 10000 }]);
    const foils = await one(sheet.id, 'foils');
    const form = screen('foils');
    expect((await form.put(foils.id, { foilsStatus: 'draft', reference: '250610-B', modeFront: 'new' })).body.data).toMatchObject({ foilsStatus: 'draft', reference: '250610-B' });
    const done = await form.put(foils.id, { foilsStatus: 'complete' });
    // Received: to QC first (owner 2026-12-26), its block Ready once checked
    expect([done.body.data.foilsStatus, (await get(foils.id)).status, (await get(foils.id)).toolId === null, done.body.data.stage]).toEqual(['complete', 'done', true, 3]);
    expect((await inT((ctx) => steps().qc(ctx, foils.id, {}))).toolId === null).toBe(false);
    // The die drawing's Repeat: with the earlier job's reference, kept after a reload; nothing goes to a vendor
    const die = await one(sheet.id, 'die_drawing');
    const dd = screen('die-drawing');
    expect((await dd.put(die.id, { mode: 'repeat' })).body.message).toBe('A repeat die drawing names the earlier job its die is from (the reference)');
    expect((await dd.put(die.id, { mode: 'repeat', reference: '240901-A' })).body.data).toMatchObject({ mode: 'repeat', reference: '240901-A', dieDrawingStatus: 'pending' });
    expect((await dd.get(die.id)).body.data.mode).toBe('repeat');
    expect(await refusal(send(die.id))).toBe(`${die.number} is a repeat: the die of 240901-A is used again, nothing is sent. Mark it received, or set it to new to send it to a vendor`);
    expect((await inT((ctx) => steps().markDone(ctx, die.id, { note: 'old die checked' }))).status).toBe('done');
  });

  test('extra printing plates count their quantity and Pantone inks; the reports\' Deleted tab and dates; the step\'s moved history shows', async () => {
    const o = await order({}, { processSide: 'both', front: { colors: { ...cmyk, pantone: true }, pantoneInkIds: [t.pantone] }, back: { colors: { k: true } } });
    const plate = await one((await plan([{ artworkId: o.aw, ups: 4, productionQty: 10000 }])).id, 'printing_plate');
    const form = screen('printing-plate');
    const entry = {
      entryDate: localToday('Asia/Kolkata'), extraFrontSide: { colors: { k: true, pantone: true }, pantoneInkCodes: [legacyId(t.pantone)] }, extraBackSide: { colors: { c: true } },
      extraPlateDetails: { front: { k: '2' }, back: { c: 'scratch on plate' } }, extraPlateColorReasons: { front: { k: 'Plate cracked', pantone: 'Shade off' }, back: { c: 'Scratched' } },
    };
    const saved = (await form.put(plate.id, { extraPlate: true, extraPlateEntries: [entry] })).body.data;
    // K 2 + one Pantone ink + C 1 = 4 extra plates (the old team's Extra Plate Qty); kept as typed after a reload
    expect([saved.noOfExtraPlates, saved.extraPlateEntries[0].extraPlateDetails.front.k, saved.extraPlateEntries[0].extraFrontSide.pantoneInkCodes.map((x: { materialName: string }) => x.materialName)])
      .toEqual([4, '2', ['Pantone 186 C']]);
    const listed = await inT((ctx) => steps().list(ctx, { kinds: ['printing_plate'] }));
    expect([(listed.data[0] as { extraPlates: number }).extraPlates, (listed.data[0] as { totalPlates: number }).totalPlates]).toEqual([4, 5 + 1 + 4]);
    // A list page's steps read together are as each read alone; the search finds one by its design's Art Work number
    const ids = listed.data.map((r) => r.id);
    expect(await inT((ctx) => steps().getMany(ctx, ids))).toEqual(await inT(async (ctx) => { const each = []; for (const id of ids) each.push(await steps().get(ctx, id)); return each; }));
    const design = (await get(plate.id)).rows[0].designNumber as string;
    expect((await inT((ctx) => steps().list(ctx, { kinds: ['printing_plate'], q: design }))).data.map((r) => r.id)).toContain(plate.id);
    expect((await inT((ctx) => steps().list(ctx, { kinds: ['printing_plate'], q: 'no such design' }))).data).toEqual([]);
    // The Deleted tab (record status 2) shows the cancelled ones
    await cancel(plate.id, 'job put off');
    const deleted = await form.list({ $and: [{ status: 2 }] }, 'all');
    expect(deleted.body.data.data.map((r: { number: string }) => r.number)).toEqual([plate.number]);
    // The reports' dates: made on (date), outside the days asked: none
    const today = localToday('Asia/Kolkata');
    expect((await form.list({ $and: [{ date: { $gte: today, $lte: today } }] }, 'all')).body.data.data).toHaveLength(1);
    expect((await form.list({ $and: [{ date: { $gte: '2020-01-01', $lte: '2020-01-31' } }] }, 'all')).body.data.data).toHaveLength(0);
    // A step moved from the current app shows its old logs and the vendor's emailed responses
    await owner.query(`insert into change_log (tenant_id, doc_type, doc_id, action, changes, reason, at) values
      ($1, 'PS', $2, 'update', $3, 'Current app: Viewed by Vendor (opened)', now() - interval '2 days'),
      ($1, 'PS', $2, 'update', $4, 'Current app: the vendor''s emailed response', now() - interval '1 day')`,
    [t.tenantId, plate.id, JSON.stringify([{ field: 'currentAppLog', from: null, to: { action: 'Viewed by Vendor', by: 'Vendor', role: 'Vendor', fileUrl: null } }]),
      JSON.stringify([{ field: 'vendorResponse', from: null, to: { from: 'patelaryan2707+vendor-plates@gmail.com', fileUrl: '/api/public/download-vendor-attachment/PrintingPlate/x/0', comments: 'Plates ready' } }])]);
    const page = (await form.get(plate.id)).body.data;
    expect([page.plateLogs.map((l: { action: string }) => l.action), page.vendorResponses.map((r: { comments: string; emailFrom: string }) => [r.comments, r.emailFrom])])
      .toEqual([['Viewed by Vendor', 'Cancelled'], [['Plates ready', 'patelaryan2707+vendor-plates@gmail.com']]]);
  });

  test('the Printing Plate form (owner 2026-12-25: "not update that perfect way"): each artwork\'s colours and Pantone inks, the file name sent, an extra plate\'s designer from the form\'s list, who sent, received and took it back', async () => {
    const o = await order({}, { processSide: 'both', front: { colors: { ...cmyk, pantone: true }, pantoneInkIds: [t.pantone] }, back: { colors: { k: true } } });
    const plate = await one((await plan([{ artworkId: o.aw, ups: 4, productionQty: 10000 }])).id, 'printing_plate');
    const form = screen('printing-plate');
    // What the job prints, per artwork as the old Job Sheet carried it: the form's colour boxes and plate counts come from it
    const art = (await form.get(plate.id)).body.data.jobCardNo.artWorkDetails[0];
    expect([art.printingFrontSide.colors, art.printingFrontSide.pantoneInkCodes.map((x: { materialName: string }) => x.materialName), art.printingBackSide.colors])
      .toEqual([{ ...cmyk, pantone: true }, ['Pantone 186 C'], { c: false, m: false, y: false, k: true, pantone: false }]);
    // Sent with its file's name: the name is back on the page after a reload, the sender named in the history
    const sent = await http().post(`/compat/admin/printing-plate/${legacyId(plate.id)}/send-plate`).set(as('admin'))
      .send({ vendorName: legacyId(t.ajanta), emailRecipients: { sendToVendor: true, sendToManual: false }, plateFileUrl: DRIVE, fileName: 'JS-front.cdr', plateRequirements: 'CTP plates' });
    expect(sent.status).toBe(200);
    const page = (await form.get(plate.id)).body.data;
    expect([page.plateFileName, page.plateLogs.map((l: { action: string; performedByName?: string }) => [l.action, l.performedByName])]).toEqual(['JS-front.cdr', [['Sent to Vendor (Sent 1)', 'admin']]]);
    // An extra plate whose designer is picked from the form's list (its short id): saved, the designer named
    const entry = { entryDate: localToday('Asia/Kolkata'), entryDesignerId: legacyId(t.users.admin.id), entryDesignerName: 'admin', extraFrontSide: { colors: { c: true } }, extraPlateDetails: { front: { c: '1' } }, extraPlateColorReasons: { front: { c: 'Vendor Mistake' } } };
    const saved = await form.put(plate.id, { extraPlate: true, extraPlateEntries: [entry] });
    expect([saved.status, saved.body.data.extraPlateEntries.map((e: { entryDesignerName: string }) => e.entryDesignerName), saved.body.data.noOfExtraPlates]).toEqual([200, ['admin'], 1]);
    // Received, then taken back with its reason: both in the history, with who did it
    expect((await http().post(`/compat/admin/printing-plate/${legacyId(plate.id)}/mark-received`).set(as('admin')).send({})).status).toBe(200);
    expect((await http().post(`/compat/admin/printing-plate/${legacyId(plate.id)}/undo-received`).set(as('admin')).send({ reason: 'came in for another job' })).status).toBe(200);
    const after = (await form.get(plate.id)).body.data;
    expect(after.plateLogs.map((l: { action: string; performedByName?: string; comments?: string | null }) => [l.action, l.performedByName, l.comments ?? null]))
      .toEqual([['Sent to Vendor (Sent 1)', 'admin', 'CTP plates'], ['Marked Received', 'admin', null], ['Received Taken Back', 'admin', 'came in for another job']]);
  });

  test('a received plate (owner 2026-12-25, PS "is done: it can\'t be edited"): its extra plates are still added, the form\'s other fields are kept as they were; anything else is refused with what to do', async () => {
    // Coating: received, then the form saved as it stands with one extra plate
    const c = await order({ productId: t.product3 }, { processSide: 'both', front: { colors: cmyk }, back: { colors: { k: true }, coatingIds: [t.dripOff] } });
    const coat = await one((await plan([{ artworkId: c.aw, ups: 4, productionQty: 10000 }])).id, 'coating_plate');
    const coatForm = screen('coating-plate');
    await send(coat.id);
    expect((await http().post(`/compat/admin/coating-plate/${legacyId(coat.id)}/mark-received`).set(as('admin')).send({})).status).toBe(200);
    const page = (await coatForm.get(coat.id)).body.data;
    const saved = await coatForm.put(coat.id, { ...page, vendorName: legacyId(t.shiv), extraPlate: true, colorCode: 'k', noOfExtraPlates: 1, extraPlateReason: 'Vendor Mistake', extraPlateDate: localToday('Asia/Kolkata') });
    expect([saved.status, saved.body.message]).toEqual([200, 'CoatingPlate updated successfully']);
    const coated = await get(coat.id);
    expect([coated.status, coated.supplierId, coated.details]).toMatchObject(['done', t.ajanta, { extras: [{ count: 1, reason: 'Vendor Mistake' }] }]);
    // Saved again with nothing changed: fine
    expect((await coatForm.put(coat.id, (await coatForm.get(coat.id)).body.data)).status).toBe(200);
    // Straight to the service: a change other than its extra plates is refused, saying how to change it
    expect(await refusal(inT((ctx) => steps().update(ctx, coat.id, { supplierId: t.shiv }))))
      .toBe(`${coat.number} is received: only its extra plates are added now. Take the receipt back (Undo) to change the rest`);
    // Printing: the same once received
    const o = await order({}, { front: { colors: cmyk } });
    const plate = await one((await plan([{ artworkId: o.aw, ups: 4, productionQty: 10000 }])).id, 'printing_plate');
    await send(plate.id);
    expect((await http().post(`/compat/admin/printing-plate/${legacyId(plate.id)}/mark-received`).set(as('admin')).send({})).status).toBe(200);
    const entry = { entryDate: localToday('Asia/Kolkata'), extraFrontSide: { colors: { c: true } }, extraPlateDetails: { front: { c: '1' } }, extraPlateColorReasons: { front: { c: 'Vendor Mistake' } } };
    const printed = await screen('printing-plate').put(plate.id, { vendorName: legacyId(t.shiv), extraPlate: true, extraPlateEntries: [entry] });
    expect([printed.status, printed.body.data.noOfExtraPlates]).toEqual([200, 1]);
    expect([(await get(plate.id)).status, (await get(plate.id)).supplierId]).toEqual(['done', t.ajanta]);
    // The plate page (owner 2026-12-25, the forms rebuilt): its designer by id, the extra plates as one list of lines
    // (several for a coating plate too), read back as they were saved
    expect((await coatForm.get(coat.id)).body.data.designerId).toBe(legacyId(t.users.admin.id));
    const two = [{ date: localToday('Asia/Kolkata'), designerId: legacyId(t.users.admin.id), count: 2, reason: 'Wrong Gripper' }, { date: localToday('Asia/Kolkata'), designerId: null, count: 1, reason: 'Vendor Mistake' }];
    expect((await coatForm.put(coat.id, { extras: two })).status).toBe(200);
    expect((await coatForm.get(coat.id)).body.data.extraRows.map((e: { count: number; reason: string; designerName: string }) => [e.count, e.reason, e.designerName])).toEqual([[2, 'Wrong Gripper', 'admin'], [1, 'Vendor Mistake', '']]);
    const ink = { date: localToday('Asia/Kolkata'), designerId: legacyId(t.users.admin.id), side: 'back', colour: 'pantone', qty: 1, inkIds: [legacyId(t.pantone)], reason: 'Separation Problem' };
    const kept = (await screen('printing-plate').get(plate.id)).body.data.extraRows;
    expect((await screen('printing-plate').put(plate.id, { extras: [...kept, ink] })).status).toBe(200);
    const lines = (await screen('printing-plate').get(plate.id)).body.data;
    expect([lines.noOfExtraPlates, lines.extraRows.map((e: { side: string; colour: string; qty: number; inkNames: string[]; reason: string }) => [e.side, e.colour, e.qty, e.inkNames, e.reason])])
      .toEqual([2, [['front', 'c', 1, [], 'Vendor Mistake'], ['back', 'pantone', 1, ['Pantone 186 C'], 'Separation Problem']]]);
    // A line without its reason is refused, saying which
    expect((await coatForm.put(coat.id, { extras: [{ date: localToday('Asia/Kolkata'), count: 1, reason: '' }] })).body.message).toBe('Extra coating plates 1: say why they are needed (the reason)');
    // A cancelled step is still not edited
    const die = await one((await plan([{ artworkId: (await order({}, { front: { colors: cmyk }, dieCut: true })).aw, ups: 4, productionQty: 10000 }])).id, 'die_drawing');
    await cancel(die.id, 'not needed');
    expect(await refusal(inT((ctx) => steps().update(ctx, die.id, { details: { extras: [] } })))).toBe(`${die.number} is cancelled: it can't be edited`);
  });

  test('a Job Sheet changed after Move to Process: its open steps follow (plate counts, one no longer needed cancelled, one needed again made); sent ones stay', async () => {
    const a = await order({}, { front: { colors: cmyk, foils: true, foilsDetails: ['Gold'] } });
    const sheet = await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }]);
    await setStatus(a.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, sheet.id, NO_PDF));
    const plate = await one(sheet.id, 'printing_plate');
    const foils = await one(sheet.id, 'foils');
    expect(plate.details).toMatchObject({ frontPlates: 4, backPlates: 0 });
    // The SOB changed (black on the back too, no foils now), the sheet completed again
    const sobId = (await inT((ctx) => app.get(DocumentService).flow(ctx, a.aw))).find((f) => f.docType === 'SOB')?.id as string;
    const changed = await owner.query(`update sales_order_bookings set process_side = 'both', back = jsonb_set(back, '{colors,k}', 'true'::jsonb), front = jsonb_set(front, '{foils}', 'false'::jsonb) where id = $1`, [sobId]);
    expect(changed.rowCount).toBe(1);
    await inT((ctx) => sheets().reopen(ctx, sheet.id, 'back printed too'));
    await inT((ctx) => sheets().complete(ctx, sheet.id, NO_PDF));
    expect((await get(plate.id)).details).toMatchObject({ frontPlates: 4, backPlates: 1 });
    expect(await get(foils.id)).toMatchObject({ status: 'cancelled', cancelReason: `No longer needed on ${sheet.number} after its change` });
    // Foils back on the SOB: the kind was moved to process on this sheet, so its ArtWork gets a new foils step
    await owner.query(`update sales_order_bookings set front = jsonb_set(jsonb_set(front, '{foils}', 'true'::jsonb), '{foilsDetails}', '["Silver"]'::jsonb) where id = $1`, [sobId]);
    await inT((ctx) => sheets().reopen(ctx, sheet.id, 'foils back'));
    await inT((ctx) => sheets().complete(ctx, sheet.id, NO_PDF));
    const shown = await inT((ctx) => steps().ofSheet(ctx, sheet.id));
    expect(shown.steps.filter((x) => x.kind === 'foils').map((x) => [x.status, x.artworkNumber])).toEqual([['cancelled', a.awNumber], ['pending', a.awNumber]]);
    // Cancelled by hand, it is not made again by a later change
    await cancel(shown.steps.filter((x) => x.kind === 'foils' && x.status === 'pending')[0].id, 'client dropped the foils');
    await inT((ctx) => sheets().reopen(ctx, sheet.id, 'paper changed'));
    await inT((ctx) => sheets().complete(ctx, sheet.id, NO_PDF));
    expect((await inT((ctx) => steps().ofSheet(ctx, sheet.id))).steps.filter((x) => x.kind === 'foils').map((x) => x.status)).toEqual(['cancelled', 'cancelled']);
    // A sent step is kept as it was
    await send(plate.id);
    await inT((ctx) => sheets().reopen(ctx, sheet.id, 'one more look'));
    await inT((ctx) => sheets().complete(ctx, sheet.id, NO_PDF));
    expect((await get(plate.id)).status).toBe('sent');
  });
});

describe('one flow Details > Sent > Received > QC > Ready, and our stock at the vendor (owner 2026-12-26)', () => {
  const stock = () => app.get(VendorStockService);
  const balance = async (supplierId = t.ajanta, kind = 'printing_plate') => (await inT((ctx) => stock().balance(ctx, supplierId, kind as never))).balance;
  const qc = (id: string, input: Record<string, unknown>) => inT((ctx) => steps().qc(ctx, id, input));

  test('500 blank plates at the vendor; a job of 4 leaves 496; a plate rejected at QC: the vendor\'s mistake keeps 496, ours makes 495; Ready once all pass; extras, a count, a cancel and a short stock', async () => {
    // The setting on: a new tool would wait To inspect; its QC is that inspection, so it is Ready once passed
    await inT((ctx) => app.get(SettingsService).set(ctx, 'tools.received_inspection', true));
    await inT((ctx) => stock().addByHand(ctx, { supplierId: t.ajanta, kind: 'printing_plate', quantity: 500, note: 'CTP plates bought, kept at Ajanta' }));
    expect(await balance()).toBe(500);
    const plate = await one((await plan([{ artworkId: (await order()).aw, ups: 4, productionQty: 10000 }])).id, 'printing_plate');
    expect([plate.stage, plate.qc.state, plate.vendorStock]).toEqual([1, null, { label: 'Blank printing plates', tracked: false, balance: 0, usedHere: 0, supplierName: null }]);
    // Sent: its 4 plates out of our 500
    await send(plate.id);
    const sent = await get(plate.id);
    expect([sent.stage, sent.vendorStock]).toEqual([2, { label: 'Blank printing plates', tracked: true, balance: 496, usedHere: 4, supplierName: 'Ajanta Plates' }]);
    // Received: to QC, its tool not yet made
    const received = await inT((ctx) => steps().markDone(ctx, plate.id, { note: 'plates in' }));
    expect([received.stage, received.qc.state, received.qc.pieces, received.toolId]).toEqual([3, 'waiting', 4, null]);
    expect(await refusal(qc(plate.id, { passed: 4, rejected: 1 }))).toBe('Passed and rejected add up to the 4 pieces received (4 + 1)');
    expect(await refusal(qc(plate.id, { rejected: 1 }))).toBe('Whose mistake is it: the vendor\'s (it remakes from its own) or ours (the remake uses our stock at the vendor)?');
    expect(await refusal(qc(plate.id, { rejected: 1, fault: 'vendor', note: 'bad' }))).toBe('What is wrong with the rejected pieces? Say it (at least 5 characters)');
    // One rejected, the vendor's mistake: back to the vendor for a remake (round 2), our stock stays 496
    const remake = await qc(plate.id, { rejected: 1, fault: 'vendor', note: 'Magenta plate scratched' });
    expect([remake.status, remake.stage, remake.currentRound, remake.qc.state, remake.vendorStock.balance]).toEqual(['sent', 2, 2, null, 496]);
    expect(remake.rounds.at(-1)).toMatchObject({ roundNo: 2, requirements: 'Remake 1 plate (the vendor\'s mistake): Magenta plate scratched', links: [] });
    // Back: only the remade one is checked; rejected again, our mistake this time (wrong gripper given): 495
    expect((await inT((ctx) => steps().markDone(ctx, plate.id, {}))).qc.pieces).toBe(1);
    const ours = await qc(plate.id, { passed: 0, rejected: 1, fault: 'ours', note: 'We gave the wrong gripper' });
    expect([ours.currentRound, ours.vendorStock.balance, ours.vendorStock.usedHere]).toEqual([3, 495, 5]);
    // Back again, passed: Ready, its plate in the Tool master, Ready to use
    await inT((ctx) => steps().markDone(ctx, plate.id, {}));
    const ready = await qc(plate.id, { passed: 1 });
    expect([ready.stage, ready.qc.state, ready.toolId !== null, (await inT((ctx) => app.get(ToolsService).get(ctx, ready.toolId as string))).condition]).toEqual([6, 'passed', true, 'ready']);
    expect(ready.qc.checks.map((c) => [c.roundNo, c.pieces, c.passed, c.rejected, c.fault])).toEqual([[1, 4, 3, 1, 'vendor'], [2, 1, 0, 1, 'ours'], [3, 1, 1, 0, null]]);
    expect(await refusal(qc(plate.id, {}))).toBe(`${plate.number} is checked already (Ready)`);
    // Extra plates use our stock too, except one the vendor got wrong
    const extra = (reason: string) => ({ date: localToday('Asia/Kolkata'), side: 'front', colour: 'k', reason });
    await inT((ctx) => steps().update(ctx, plate.id, { details: { extras: [extra('WRONG_GRIPPER'), extra('VENDOR_MISTAKE: dot gain')] }, reason: 'two extra plates' }));
    expect(await balance()).toBe(494);
    // The count put right at the vendor, with why
    expect(await refusal(inT((ctx) => stock().count(ctx, { supplierId: t.ajanta, kind: 'printing_plate', count: 490 })))).toBe('Why does the count differ? Say it (at least 5 characters)');
    await inT((ctx) => stock().count(ctx, { supplierId: t.ajanta, kind: 'printing_plate', count: 490, note: 'Counted at Ajanta: 4 bent' }));
    expect(await balance()).toBe(490);
    // Another job sent and cancelled: its plates come back to our stock
    const second = await one((await plan([{ artworkId: (await order()).aw, ups: 4, productionQty: 10000 }])).id, 'printing_plate');
    await send(second.id);
    expect(await balance()).toBe(486);
    await cancel(second.id, 'order on hold');
    expect(await balance()).toBe(490);
    // A vendor with none of ours: its own plates, nothing counted
    const third = await one((await plan([{ artworkId: (await order()).aw, ups: 4, productionQty: 10000 }])).id, 'printing_plate');
    await send(third.id, { supplierId: t.shiv, sendToVendor: false, emailRecipients: { sendToManual: true, manualEmail: 'hetnpatel2004+prepress-parthoffset-in@gmail.com' } });
    expect((await get(third.id)).vendorStock).toMatchObject({ tracked: false, usedHere: 0, supplierName: 'Shiv Dies' });
    // Short: refused, said how many are there
    await inT((ctx) => stock().count(ctx, { supplierId: t.ajanta, kind: 'printing_plate', count: 2, note: 'Most taken back to our store' }));
    const fourth = await one((await plan([{ artworkId: (await order()).aw, ups: 4, productionQty: 10000 }])).id, 'printing_plate');
    expect(await refusal(send(fourth.id))).toBe(`Our blank printing plates at Ajanta Plates: 2 left, 4 more needed for ${fourth.number}. Add them on Process Approval › Stock at vendors first`);
    const moves = await inT((ctx) => stock().history(ctx, t.ajanta, 'printing_plate'));
    expect([moves.balance, moves.moves.map((m) => [m.what, m.quantity])]).toEqual([2, [['counted', -488], ['returned', 4], ['used', -4], ['counted', -4], ['used', -1], ['used', -1], ['used', -4], ['added', 500]]]);
    // Its Received taken back after the check: the check goes with it, its plate out of use
    const back = await inT((ctx) => steps().undoDone(ctx, plate.id, 'counted wrong, not all in'));
    expect([back.stage, back.qc.state, back.qc.checks.at(-1)?.cancelledAt !== null, back.toolId]).toEqual([2, null, true, null]);
  });

  test('sent from our store to its end, a plate and a die: the store goes down, the job uses its pieces, received, QC, Ready; what the vendor used stays used', async () => {
    const store = (await inT((ctx) => app.get(OrgService).createStorageLocation(ctx, { plantId: t.ahd, code: 'MAIN', name: 'Main store' }))).id;
    const inStore = (itemId: string) => inT(async (ctx) => (await app.get(StockLedgerService).balances(ctx, { itemId })).reduce((n, b) => n + b.quantity, 0));
    const sendBlanks = (name: string, kind: string, supplierId: string, have: number, quantity: number) => inT(async (ctx) => {
      const item = await app.get(ItemsService).create(ctx, { itemType: 'other', name, stockUom: 'Nos' });
      await app.get(StockLedgerService).post(ctx, { lines: [{ movementType: 'opening', itemId: item.id, storageLocationId: store, batch: 'B1', quantity: have, uom: 'Nos', rate: 100 }] });
      const trf = await app.get(StockTransferService).create(ctx, { purpose: 'send_to_vendor', toSupplierId: supplierId, vendorStockKind: kind, lines: [{ itemId: item.id, storageLocationId: store, batch: 'B1', quantity }] });
      await app.get(StockTransferService).submit(ctx, trf.id);
      return { itemId: item.id, trf };
    });
    const plates = await sendBlanks('Blank CTP plate', 'printing_plate', t.ajanta, 600, 500);
    const boards = await sendBlanks('Die board', 'die_drawing', t.shiv, 30, 20);
    expect([await inStore(plates.itemId), await balance(), await inStore(boards.itemId), await balance(t.shiv, 'die_drawing')]).toEqual([100, 500, 10, 20]);
    const sheet = await plan([{ artworkId: (await fullOrder()).aw, ups: 6, productionQty: 10000 }]);
    // The plate: its pieces out of ours at the vendor; one rejected, the vendor's mistake, changes nothing of ours
    const plate = await one(sheet.id, 'printing_plate');
    await send(plate.id);
    const used = (await get(plate.id)).vendorStock.usedHere;
    expect([used > 0, await balance()]).toEqual([true, 500 - used]);
    await inT((ctx) => steps().markDone(ctx, plate.id, {}));
    await qc(plate.id, { rejected: 1, fault: 'vendor', note: 'Plate scratched' });
    expect(await balance()).toBe(500 - used);
    const readyPlate = await receivedOk(plate.id);
    expect([readyPlate.stage, readyPlate.qc.state, readyPlate.toolId !== null, await balance()]).toEqual([6, 'passed', true, 500 - used]);
    // The die: one board; its drawing approved, the die received; rejected, our mistake, takes another board
    const die = await one(sheet.id, 'die_drawing');
    const sent = await inT((ctx) => steps().send(ctx, die.id, { supplierId: t.shiv, sendToVendor: false, emailRecipients: { sendToManual: true, manualEmail: 'hetnpatel2004+prepress-parthoffset-in@gmail.com' }, fileUrl: 'https://files.example/die.pdf' }));
    expect(await balance(t.shiv, 'die_drawing')).toBe(19);
    await respond(tokenOf(sent.links, 'manual'));
    await inT((ctx) => steps().review(ctx, die.id, { action: 'Approved' }));
    await inT((ctx) => steps().markDone(ctx, die.id, {}));
    await qc(die.id, { passed: 0, rejected: 1, fault: 'ours', note: 'We gave the wrong size' });
    expect(await balance(t.shiv, 'die_drawing')).toBe(18);
    const readyDie = await receivedOk(die.id);
    expect([readyDie.stage, readyDie.qc.state, readyDie.toolId !== null, await balance(t.shiv, 'die_drawing')]).toEqual([6, 'passed', true, 18]);
    // Used: neither send is cancelled any more, and our store is as it was
    for (const x of [plates, boards]) expect(await refusal(inT((ctx) => app.get(StockTransferService).cancel(ctx, x.trf.id, 'sent by mistake')))).toMatch(/can't be cancelled/);
    expect([await inStore(plates.itemId), await inStore(boards.itemId)]).toEqual([100, 10]);
  });

  /** Attacks (owner 2026-12-26: "aggressive testing"): two at once, plates from before our stock, undone out of order, numbers that make no sense */
  const settle = async (work: (() => Promise<unknown>)[]) => (await Promise.all(work.map((w) => refusal(w())))).filter((r) => r === null).length;
  const plateStep = async () => one((await plan([{ artworkId: (await order()).aw, ups: 4, productionQty: 10000 }])).id, 'printing_plate');
  const add = (quantity: number) => inT((ctx) => stock().addByHand(ctx, { supplierId: t.ajanta, kind: 'printing_plate', quantity, note: 'Blank plates at Ajanta' }));

  test('attack: two jobs sent at once for the last 4 plates, one QC pressed twice, one Received pressed twice: once each, never below 0', async () => {
    await add(4);
    const [a, b] = [await plateStep(), await plateStep()];
    expect(await settle([() => send(a.id), () => send(b.id)])).toBe(1);
    expect(await balance()).toBe(0);
    const [went] = [await get(a.id), await get(b.id)].filter((x) => x.status === 'sent');
    expect(await settle([() => inT((ctx) => steps().markDone(ctx, went.id, {})), () => inT((ctx) => steps().markDone(ctx, went.id, {}))])).toBe(1);
    // Our mistake with none of ours left there: refused whole, the step still waits for its QC
    expect(await refusal(qc(went.id, { rejected: 1, fault: 'ours', note: 'Wrong gripper given' }))).toMatch(/0 left, 1 more needed/);
    expect([(await get(went.id)).qc.state, await balance()]).toEqual(['waiting', 0]);
    await add(3);
    const reject = () => qc(went.id, { rejected: 1, fault: 'ours', note: 'Wrong gripper given' });
    expect(await settle([reject, reject])).toBe(1);
    expect(await balance()).toBe(2);
    await inT((ctx) => steps().markDone(ctx, went.id, {}));
    expect(await settle([() => qc(went.id, { passed: 1 }), () => qc(went.id, { passed: 1 })])).toBe(1);
    expect([(await get(went.id)).stage, await balance()]).toEqual([6, 2]);
  });

  test('attack: numbers that make no sense at QC are refused and change nothing', async () => {
    await add(10);
    const s = await plateStep();
    expect(await refusal(qc(s.id, { passed: 4 }))).toMatch(/checked once it is received/);
    await send(s.id);
    expect(await refusal(qc(s.id, { passed: 4 }))).toMatch(/checked once it is received/);
    await inT((ctx) => steps().markDone(ctx, s.id, {}));
    for (const bad of [{ passed: 5, rejected: -1 }, { passed: -1, rejected: 5, fault: 'vendor', note: 'all scratched' }, { passed: 2.5, rejected: 1.5, fault: 'vendor', note: 'half a plate' },
      { passed: 'four' }, { rejected: 5, fault: 'vendor', note: 'more than came' }, { rejected: 1, fault: 'nobody', note: 'scratched' }]) {
      expect(await refusal(qc(s.id, bad)), JSON.stringify(bad)).not.toBeNull();
    }
    expect([(await get(s.id)).qc.state, (await get(s.id)).qc.checks.length, await balance()]).toEqual(['waiting', 0, 6]);
  });

  test('plates a vendor made from its own before ours were there are not taken from ours when they come in; a remake of our mistake after is', async () => {
    const early = await plateStep();
    await send(early.id);
    expect((await get(early.id)).vendorStock.usedHere).toBe(0);
    await add(500);
    await inT((ctx) => steps().markDone(ctx, early.id, {}));
    expect(await balance()).toBe(500);
    await qc(early.id, { rejected: 1, fault: 'vendor', note: 'Plate scratched' });
    expect(await balance()).toBe(500);
    await inT((ctx) => steps().markDone(ctx, early.id, {}));
    await qc(early.id, { passed: 0, rejected: 1, fault: 'ours', note: 'Wrong gripper given' });
    expect(await balance()).toBe(499);
    await receivedOk(early.id);
    expect(await balance()).toBe(499);
    // Taken back and received again: still its own plates
    await inT((ctx) => steps().undoDone(ctx, early.id, 'one plate is missing'));
    await receivedOk(early.id);
    expect(await balance()).toBe(499);
    // An extra asked before ours came is not taken when the step is saved today; one asked today is
    const extra = (date: string) => ({ date, side: 'front', colour: 'k', reason: 'WRONG_GRIPPER' });
    await inT((ctx) => steps().update(ctx, early.id, { details: { extras: [extra('2026-01-05')] }, reason: 'an old extra plate written down' }));
    expect(await balance()).toBe(499);
    await inT((ctx) => steps().update(ctx, early.id, { details: { extras: [extra('2026-01-05'), extra(localToday('Asia/Kolkata'))] }, reason: 'an extra plate today' }));
    expect(await balance()).toBe(498);
    await inT((ctx) => steps().update(ctx, early.id, { details: { extras: [extra('2026-01-05')] }, reason: 'today\'s was not made' }));
    // Ordered by phone (never sent) and received now: uses ours
    const phone = await plateStep();
    await inT((ctx) => steps().update(ctx, phone.id, { supplierId: t.ajanta }));
    await receivedOk(phone.id);
    expect(await balance()).toBe(495);
    await inT((ctx) => steps().undoDone(ctx, phone.id, 'it was not ours that came'));
    expect(await balance()).toBe(499);
    // A job sent after ours came uses ours
    await send((await plateStep()).id);
    expect(await balance()).toBe(495);
  });

  test('attack: undone in every order the count comes back whole: cancel after a rejection, another vendor, reinstated and sent again', async () => {
    await add(100);
    const s = await plateStep();
    await send(s.id);
    await inT((ctx) => steps().markDone(ctx, s.id, {}));
    await qc(s.id, { rejected: 2, fault: 'ours', note: 'We gave the old file' });
    expect(await balance()).toBe(94);
    await cancel(s.id, 'job stopped by the customer');
    expect(await balance()).toBe(100);
    expect(await refusal(cancel(s.id, 'job stopped by the customer'))).not.toBeNull();
    expect(await balance()).toBe(100);
    // Sent, then sent to another vendor: ours come back
    const m = await plateStep();
    await send(m.id);
    expect(await balance()).toBe(96);
    await send(m.id, { supplierId: t.shiv, sendToVendor: false });
    expect(await balance()).toBe(100);
    await send(m.id);
    expect(await balance()).toBe(96);
    // Every move adds up to the count shown
    const h = await inT((ctx) => stock().history(ctx, t.ajanta, 'printing_plate'));
    expect(h.moves.reduce((n, x) => n + x.quantity, 0)).toBe(96);
  });

  test('a die drawing: the designer approves the drawing, then the die is received and checked as every tool; foils received by its form waits for QC; over the screens: the QC and Stock at vendors, with their rights', async () => {
    const o = await fullOrder();
    const sheet = await plan([{ artworkId: o.aw, ups: 6, productionQty: 10000 }]);
    const die = await one(sheet.id, 'die_drawing');
    const sent = await inT((ctx) => steps().send(ctx, die.id, { supplierId: t.shiv, sendToVendor: false, emailRecipients: { sendToManual: true, manualEmail: 'hetnpatel2004+prepress-parthoffset-in@gmail.com' }, fileUrl: 'https://files.example/die.pdf' }));
    await respond(tokenOf(sent.links, 'manual'));
    // The answer and the approval are the drawing's: still Sent, no tool yet, nothing to check yet
    expect((await get(die.id)).stage).toBe(2);
    const approved = await inT((ctx) => steps().review(ctx, die.id, { action: 'Approved' }));
    expect([approved.status, approved.stage, approved.qc.state, approved.qc.checks.length, approved.toolId]).toEqual(['drawing_approved', 2, null, 0, null]);
    expect(await refusal(inT((ctx) => steps().qc(ctx, die.id, { passed: 1, rejected: 0 })))).toMatch(/checked once it is received/);
    // On the screen's list it is still pending, its drawing Approved
    const shown = (await http().get(`/compat/admin/die-drawing/${legacyId(die.id)}`).set(as('admin'))).body.data;
    expect([shown.dieDrawingStatus, shown.plateStatus, shown.stage]).toEqual(['pending', 'Approved', 2]);
    // Received: to check. Taken back by mistake: approved again, not asked of the designer twice
    const came = await inT((ctx) => steps().markDone(ctx, die.id, {}));
    expect([came.status, came.stage, came.qc.state, came.toolId]).toEqual(['done', 3, 'waiting', null]);
    expect((await inT((ctx) => steps().undoDone(ctx, die.id, 'not in yet, wrong die'))).status).toBe('drawing_approved');
    await inT((ctx) => steps().markDone(ctx, die.id, {}));
    // Rejected: the vendor makes it again, received straight from there (the drawing stands), checked, Ready
    const remake = await inT((ctx) => steps().qc(ctx, die.id, { passed: 0, rejected: 1, fault: 'vendor', note: 'Rule bent on the tuck flap' }));
    expect([remake.status, remake.stage, remake.currentRound, remake.toolId]).toEqual(['sent', 2, 2, null]);
    const ready = await receivedOk(die.id);
    expect([ready.status, ready.stage, ready.qc.state, ready.qc.checks.map((c) => [c.passed, c.rejected]), ready.toolId !== null]).toEqual(['done', 6, 'passed', [[0, 1], [1, 0]], true]);

    // The plate page's QC button and the Stock at vendors page
    expect((await http().post('/compat/admin/vendor-stock/add').set(as('admin')).send({ supplierId: legacyId(t.ajanta), kind: 'printing_plate', quantity: 10 })).body.data.balance).toBe(10);
    const plate = await one(sheet.id, 'printing_plate');
    await send(plate.id);
    await inT((ctx) => steps().markDone(ctx, plate.id, {}));
    const screen = http().post(`/compat/admin/printing-plate/${legacyId(plate.id)}/qc`);
    const rejected = await screen.set(as('plates')).send({ rejected: 2, fault: 'vendor', note: 'Cyan and black plates scratched' });
    expect([rejected.status, rejected.body.data.stage, rejected.body.data.plateStatus, rejected.body.data.qc.checks.length]).toEqual([200, 2, 'Sent to Vendor', 1]);
    const page = await http().get('/compat/admin/vendor-stock').set(as('plates'));
    expect([page.status, page.body.data.rows.find((r: { supplierName: string }) => r.supplierName === 'Ajanta Plates'), page.body.data.vendors.map((v: { name: string }) => v.name)]).toEqual([200, expect.objectContaining({ stockLabel: 'Blank printing plates', balance: 6, added: 10, used: 4 }), expect.arrayContaining(['Ajanta Plates', 'Shiv Dies'])]);
    expect((await http().post('/compat/admin/vendor-stock/add').set(as('plates')).send({ supplierId: legacyId(t.shiv), kind: 'die_drawing', quantity: 20 })).status).toBe(403);
    const added = await http().post('/compat/admin/vendor-stock/add').set(as('admin')).send({ supplierId: legacyId(t.shiv), kind: 'die_drawing', quantity: 20, note: 'Die boards at Shiv' });
    expect([added.status, added.body.data.balance, added.body.message]).toEqual([200, 20, 'Die boards at Shiv Dies: 20']);
    const history = await http().get(`/compat/admin/vendor-stock/${legacyId(t.shiv)}/die_drawing`).set(as('admin'));
    expect(history.body.data.moves.map((m: { word: string; quantity: number }) => [m.word, m.quantity])).toEqual([['Added', 20]]);
  });
});

describe('the tool cycle (owner 2026-12-24, step 2; the PDF pages 3 and 19)', () => {
  const tools = () => app.get(ToolsService);
  const moveTool = (id: string, action: string, input: Record<string, unknown> = {}) => inT((ctx) => tools().move(ctx, id, action, input));

  test('Inspect > Ready > Issued > Returned > Inspect, its uses counted; damaged blocked until repaired and inspected; retired from the store only; every move kept', async () => {
    await inT((ctx) => app.get(SettingsService).set(ctx, 'tools.received_inspection', true));
    const die = await inT((ctx) => tools().create(ctx, { kind: 'offset_die', code: 'OD-501', name: 'Pantop 40 die', productId: t.product, ups: 6, revision: 'Rev 1', location: 'Die rack 3' }));
    // Setting tools.received_inspection on: a new tool is inspected before its first issue
    expect([die.condition, die.conditionLabel, die.usageCount, die.revision, die.location]).toEqual(['inspect', 'To Inspect', 0, 'Rev 1', 'Die rack 3']);
    expect(await refusal(moveTool(die.id, 'issue', { issuedTo: 'Die cutting' }))).toBe('OD-501 is to be inspected: inspect it first');
    expect((await moveTool(die.id, 'inspect_ok')).condition).toBe('ready');
    expect(await refusal(moveTool(die.id, 'issue'))).toBe('Say what OD-501 is issued to: the operation, its job or the vendor');
    // Issued to a vendor: it stays visible as at that vendor until it is returned
    const out = await moveTool(die.id, 'issue', { issuedTo: 'Die cutting outside', supplierId: t.shiv });
    expect([out.condition, out.issuedTo, out.outSupplierId, out.issuedAt !== null]).toEqual(['issued', 'Die cutting outside', t.shiv, true]);
    expect(await refusal(inT((ctx) => tools().setStatus(ctx, die.id, 0, 'obsolete')))).toBe('OD-501 is issued: it is returned before it is retired');
    const back = await moveTool(die.id, 'return', { uses: 3 });
    expect([back.condition, back.usageCount, back.issuedTo, back.outSupplierId]).toEqual(['inspect', 3, null, null]);
    // Damaged on inspection: blocked
    expect(await refusal(moveTool(die.id, 'inspect_damaged'))).toBe('Say why (damaged: OD-501)');
    expect((await moveTool(die.id, 'inspect_damaged', { note: 'rule chipped at the tuck flap' })).condition).toBe('damaged');
    expect(await refusal(moveTool(die.id, 'issue', { issuedTo: 'Die cutting' }))).toBe('OD-501 is damaged: it is repaired and inspected again first');
    expect((await moveTool(die.id, 'repaired', { note: 'rule replaced' })).condition).toBe('inspect');
    expect((await moveTool(die.id, 'inspect_ok')).condition).toBe('ready');
    // Retired (made inactive: an obsolete revision); brought back, it is inspected first
    const retired = await inT((ctx) => tools().setStatus(ctx, die.id, 0, 'Rev 2 made'));
    expect([retired.status, retired.condition]).toEqual([0, 'retired']);
    const brought = await inT((ctx) => tools().setStatus(ctx, die.id, 1));
    expect([brought.status, brought.condition, brought.usageCount]).toEqual([1, 'inspect', 3]);
    const moves = await inT((ctx) => tools().moves(ctx, die.id));
    expect(moves.map((m) => [m.action, m.toCondition, m.uses])).toEqual([
      ['reinstate', 'inspect', null], ['retire', 'retired', null], ['inspect_ok', 'ready', null], ['repaired', 'inspect', null], ['inspect_damaged', 'damaged', null],
      ['return', 'inspect', 3], ['issue', 'issued', null], ['inspect_ok', 'ready', null], ['registered', 'inspect', null],
    ]);
    expect(moves.find((m) => m.action === 'issue')).toMatchObject({ issuedTo: 'Die cutting outside', supplierName: 'Shiv Dies', byName: expect.any(String) });
    // The moves are history: never changed
    expect(await refusal(inT((ctx) => ctx.tx.execute('update tool_moves set note = note' as never)))).toMatch(/permission denied/);

    // The Tools page: the move by the job's number, and the history
    const sheet = await plan([{ artworkId: (await fullOrder()).aw, ups: 6, productionQty: 10000 }]);
    const [{ number: sheetNumber }] = (await owner.query('select number from documents where id = $1', [sheet.id])).rows;
    const screen = (path: string, body?: object) => (body ? http().post(`/compat/admin/inventory/tools/${legacyId(die.id)}${path}`).set(as('admin')).send(body) : http().get(`/compat/admin/inventory/tools/${legacyId(die.id)}${path}`).set(as('admin')));
    expect((await screen('/move', { action: 'inspect_ok' })).body.data.condition).toBe('ready');
    const issued = await screen('/move', { action: 'issue', docNumber: sheetNumber, issuedTo: 'Die cutting, Bobst 1' });
    expect([issued.status, issued.body.data.condition, issued.body.data.issuedTo]).toEqual([200, 'issued', 'Die cutting, Bobst 1']);
    expect((await screen('/move', { action: 'issue', issuedTo: 'again' })).body.message).toBe('OD-501 is issued: it is returned and inspected first');
    expect((await screen('/moves')).body.data[0]).toMatchObject({ action: 'issue', docNumber: sheetNumber, label: 'Issue', conditionLabel: 'Issued' });
  });

  test('setting off (the default, owner 2026-12-25): a new tool is Ready at once, and again when back from its job', async () => {
    await inT((ctx) => app.get(SettingsService).set(ctx, 'tools.received_inspection', false));
    const block = await inT((ctx) => tools().create(ctx, { kind: 'emboss_block', code: 'EB-501', name: 'Logo block', artworkNumber: 'PNT-40' }));
    expect(block.condition).toBe('ready');
    // Back from its job: Ready again, its uses counted
    await moveTool(block.id, 'issue', { issuedTo: 'Embossing' });
    const back = await moveTool(block.id, 'return', { uses: 2 });
    expect([back.condition, back.usageCount]).toEqual(['ready', 2]);
  });

  test('tool life (the architecture flow, tool lifecycle test): back over its life it is Refurbish Required and the next job cannot take it; refurbished starts a new life; allowed past it only with the right, said why', async () => {
    await inT((ctx) => app.get(SettingsService).set(ctx, 'tools.received_inspection', false));
    const die = await inT((ctx) => tools().create(ctx, { kind: 'offset_die', code: 'OD-LIFE', name: 'Life die', productId: t.product, ups: 6, maxUses: 5000 }));
    expect([die.condition, die.maxUses, die.life]).toEqual(['ready', 5000, { used: 0, limit: 5000, left: 5000 }]);
    // Inside its life: Ready again after its job
    await moveTool(die.id, 'issue', { issuedTo: 'Die cutting' });
    const first = await moveTool(die.id, 'return', { uses: 3000 });
    expect([first.condition, first.life]).toEqual(['ready', { used: 3000, limit: 5000, left: 2000 }]);
    // The job that crosses its life: its uses counted, then Refurbish Required
    await moveTool(die.id, 'issue', { issuedTo: 'Die cutting' });
    const over = await moveTool(die.id, 'return', { uses: 2500 });
    expect([over.condition, over.conditionLabel, over.usageCount, over.life]).toEqual(['refurbish', 'Refurbish Required', 5500, { used: 5500, limit: 5000, left: 0 }]);
    expect(await refusal(moveTool(die.id, 'issue', { issuedTo: 'Die cutting' }))).toBe('OD-LIFE has used up its life: it is refurbished, or its further use allowed, first (Master › Tools)');
    // Allowed past its life: said why and how many more; on the screen only with its own right
    expect(await refusal(moveTool(die.id, 'allow_use', { uses: 500 }))).toBe('Say why (allow use: OD-LIFE)');
    expect(await refusal(moveTool(die.id, 'allow_use', { note: 'urgent repeat order' }))).toBe('Say how many uses more OD-LIFE is allowed');
    const allowed = await moveTool(die.id, 'allow_use', { uses: 500, note: 'urgent repeat order, new die on order' });
    expect([allowed.condition, allowed.life]).toEqual(['ready', { used: 5500, limit: 6000, left: 500 }]);
    await moveTool(die.id, 'issue', { issuedTo: 'Die cutting' });
    expect((await moveTool(die.id, 'return', { uses: 500 })).condition).toBe('refurbish');
    // Refurbished: said how, a new life from here, its total kept
    expect(await refusal(moveTool(die.id, 'refurbished'))).toBe('Say why (refurbished: OD-LIFE)');
    const renewed = await moveTool(die.id, 'refurbished', { note: 'rules replaced' });
    expect([renewed.condition, renewed.usageCount, renewed.life]).toEqual(['inspect', 6000, { used: 0, limit: 5000, left: 5000 }]);
    const moves = await inT((ctx) => tools().moves(ctx, die.id));
    expect(moves.slice(0, 5).map((m) => [m.action, m.toCondition, m.label])).toEqual([
      ['refurbished', 'inspect', 'Refurbished'], ['life_over', 'refurbish', 'Life used up'], ['return', 'ready', 'Return'], ['issue', 'issued', 'Issue'], ['allow_use', 'ready', 'Allow use'],
    ]);
    // A life set below what it has given: it waits to be refurbished from then; none: no limit
    await moveTool(die.id, 'inspect_ok');
    await moveTool(die.id, 'issue', { issuedTo: 'Die cutting' });
    await moveTool(die.id, 'return', { uses: 100 });
    expect((await inT((ctx) => tools().update(ctx, die.id, { maxUses: 50 }))).condition).toBe('refurbish');
    const free = await inT((ctx) => tools().create(ctx, { kind: 'emboss_block', code: 'EB-LIFE', name: 'No limit', artworkNumber: 'PNT-40' }));
    await moveTool(free.id, 'issue', { issuedTo: 'Embossing' });
    expect([(await moveTool(free.id, 'return', { uses: 900000 })).condition, free.life]).toEqual(['ready', { used: 0, limit: null, left: null }]);
    expect(await refusal(inT((ctx) => tools().update(ctx, free.id, { maxUses: 0 })))).toBe('The life is a whole number of uses from 1 to 10,00,00,000 (blank: no limit)');
  });

  test('a step finished in the old app made no tool: added by one press, Ready, once (2026-12-30: 260919-E)', async () => {
    const o = await fullOrder({ artworkNumber: 'PNT-OLD' });
    const die = await one((await plan([{ artworkId: o.aw, ups: 6, productionQty: 10000 }])).id, 'die_drawing');
    const add = () => inT((ctx) => steps().addTool(ctx, die.id));
    expect(await refusal(add())).toMatch(/is not ready yet: its tool is added once it is received and checked$/);
    // As the move left it: finished, no QC, no tool
    await inT((ctx) => ctx.tx.execute(sql`update documents set status = 'approved' where id = ${die.id}`));
    const done = await add();
    expect((await inT((ctx) => tools().get(ctx, done.toolId as string))).condition).toBe('ready');
    expect(await refusal(add())).toMatch(/has its tool already$/);
  });

  test('a damaged die is not reused by a repeat order (nor chosen by hand) until repaired and inspected', async () => {
    await inT((ctx) => app.get(SettingsService).set(ctx, 'tools.received_inspection', true));
    const first = await fullOrder({ artworkNumber: 'PNT-41' });
    const die = await one((await plan([{ artworkId: first.aw, ups: 6, productionQty: 10000 }])).id, 'die_drawing');
    const sent = await inT((ctx) => steps().send(ctx, die.id, { supplierId: t.ajanta, sendToVendor: true, fileUrl: 'https://files.example/die.pdf' }));
    await respond(tokenOf(sent.links));
    await inT((ctx) => steps().review(ctx, die.id, { action: 'Approved' }));
    const received = await receivedOk(die.id);
    const tool = await inT((ctx) => tools().get(ctx, received.toolId as string));
    // Registered from its step: its drawing revision (the round it was approved on); its QC was its inspection
    expect([tool.condition, tool.revision]).toEqual(['ready', 'Rev 1']);
    await moveTool(tool.id, 'inspect_damaged', { note: 'cracked board' });
    const repeat = await fullOrder({ artworkKind: 'repeat', artworkNumber: 'PNT-41' });
    const made = await make((await plan([{ artworkId: repeat.aw, ups: 6, productionQty: 10000 }])).id, 'die_drawing');
    expect([made.steps[0].status, made.notes]).toEqual(['pending', [`${made.steps[0].number}: Repeat order, but ${die.number} is damaged: it is repaired and inspected again first`]]);
    expect(await refusal(inT((ctx) => steps().reuse(ctx, made.steps[0].id, { toolId: tool.id })))).toBe(`${die.number} is damaged: it is repaired and inspected again first`);
    await moveTool(tool.id, 'repaired', { note: 'board replaced' });
    expect((await inT((ctx) => steps().reuse(ctx, made.steps[0].id, { toolId: tool.id }))).status).toBe('reused');
  });

  test('the plate count: 4 colours on one side are 4 plates; one remake (with its reason) brings it to 5; a remake says why', async () => {
    const sheet = await plan([{ artworkId: (await order()).aw, ups: 4, productionQty: 10000 }]);
    const plate = await one(sheet.id, 'printing_plate');
    const total = (d: { frontPlates: number; backPlates: number; extras: Parameters<typeof extraPlatesIn>[0][] }) => d.frontPlates + d.backPlates + d.extras.reduce((n, e) => n + extraPlatesIn(e), 0);
    expect(plate.details).toMatchObject({ frontPlates: 4, backPlates: 0, extras: [] });
    expect(total(plate.details as never)).toBe(4);
    expect(await refusal(inT((ctx) => steps().update(ctx, plate.id, { details: { extras: [{ date: '2026-12-24', side: 'front', colour: 'm', reason: '' }] } })))).toBe('Extra plate 1: say why it is needed (the reason)');
    const remade = await inT((ctx) => steps().update(ctx, plate.id, { details: { extras: [{ date: '2026-12-24', side: 'front', colour: 'm', reason: 'Magenta plate scratched' }] }, reason: 'remake' }));
    expect(total(remade.details as never)).toBe(5);
  });
});
