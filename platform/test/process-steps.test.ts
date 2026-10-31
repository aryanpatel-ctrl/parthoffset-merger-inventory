/**
 * Process steps on the database: made from a Job Sheet per kind (a printing plate from the sheet's colours and
 * machine; a coating plate only with a coating that needs one; a die drawing only when die cut; foils and emboss one
 * per ArtWork that has them), one open per sheet, kind and ArtWork, linked from the sheet; a Job Sheet edit never
 * revives or rewrites a cancelled step (an ArtWork taken off cancels its open ones); sent only to someone with an
 * email and with the file; the vendor's tracking link (wrong, expired, withdrawn: the same 404; viewed once, no other
 * write; the response on the page, append-only); the designer's decision on a die drawing only after a response;
 * done; cancel and reinstate; a repeat order reusing its tool, a tool registered from an approved die; steps never
 * holding the Job Card up, shown with it; rights per kind and plant.
 */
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
import { localToday } from '../src/modules/inventory/domain/posting-date';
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
import { JobCardService } from '../src/modules/production/job-card.service';
import { JobSheetInput, JobSheetService } from '../src/modules/production/job-sheet.service';
import { OrderFlowService } from '../src/modules/sales/order-flow.service';
import { OrderInput, OrdersService } from '../src/modules/sales/orders.service';
import { SobInput, SobService } from '../src/modules/sales/sob.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let db: DbService;
let t: {
  tenantId: string; companyId: string; ahd: string; vapi: string; mode: string; client: string; product: string; product2: string; product3: string; paper: string; pantone: string;
  dripOff: string; varnish: string; ajanta: string; shiv: string; shree: string; machine: string; users: Record<string, { id: string; token: string }>;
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
const setStatus = (id: string, status: string) => owner.query('update documents set status = $2 where id = $1', [id, status]);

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
  plantId: t.ahd, paperItemId: t.paper, paperCut: 2, wastage: 100, jobSize: '20 x 30', machineName: 'heidelberg cd 102', frontImageUrl: 'https://files.example/front.png', rows, ...extra,
}));
const make = (sheetId: string, kind: string) => inT((ctx) => steps().makeFromSheet(ctx, { jobSheetId: sheetId, kind }));
const one = async (sheetId: string, kind: string) => (await make(sheetId, kind)).steps[0];
const get = (id: string) => inT((ctx) => steps().get(ctx, id));
const send = (id: string, input: SendInput = {}) => inT((ctx) => steps().send(ctx, id, { supplierId: t.ajanta, sendToVendor: true, fileUrl: PDF, ...input }));
const cancel = (id: string, reason = 'not needed now') => inT((ctx) => steps().cancel(ctx, id, reason));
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
      dripOff: (await options.create(ctx, { kind: 'coating', name: 'Drip Off' })).id,
      varnish: (await options.create(ctx, { kind: 'coating', name: 'Gloss Varnish' })).id,
      ajanta: (await sup.create(ctx, { name: 'Ajanta Plates', ...unregistered, email: 'patelaryan2707+orders-ajantaplates-in@gmail.com', roles: ['tooling'] })).id,
      shiv: (await sup.create(ctx, { name: 'Shiv Dies', ...unregistered, roles: ['tooling'] })).id,
      shree: (await sup.create(ctx, { name: 'Shree Paper Mart', ...unregistered, email: 'patelaryan2707+sales-shree-in@gmail.com' })).id,
      machine: (await app.get(MachinesService).create(ctx, { name: 'Heidelberg CD 102', machineType: 'Printing', plateType: 'CTP', plateLengthMm: 790, plateWidthMm: 1030, gripperMm: 10 })).id,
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
    const a = await order({}, { front: { colors: cmyk, coatingIds: [t.varnish] } });
    const b = await order({ productId: t.product2 }, {
      processSide: 'both', front: { colors: { ...cmyk, pantone: true }, pantoneInkIds: [t.pantone], foils: true, foilsDetails: ['Gold'] }, back: { colors: { k: true } }, dieCut: true, emboss: true,
    });
    const sheet = await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }, { artworkId: b.aw, ups: 2, productionQty: 10000 }]);
    const plate = await one(sheet.id, 'printing-plate');
    // Front: CMYK + one Pantone = 5 plates; back: black = 1; the machine named on the sheet, from the machine master
    expect(plate).toMatchObject({
      number: `PS-${year()}-0001`, status: 'pending', plateStatus: 'Not Sent', kind: 'printing_plate', kindLabel: 'Printing Plate', artworkId: null, currentRound: 0,
      details: { kind: 'printing_plate', frontPlates: 5, backPlates: 1, extras: [] },
      machine: { id: t.machine, name: 'Heidelberg CD 102', plateLengthMm: 790, plateWidthMm: 1030, gripperMm: 10 },
      sheet: { id: sheet.id, number: sheet.number }, sides: { front: { c: true, pantoneInkIds: [t.pantone] }, back: { c: false, k: true } },
    });
    expect(plate.rows.map((r) => r.artworkNumber)).toEqual([a.awNumber, b.awNumber]);
    // A coating plate only for a coating that needs its own plate (Drip Off); a die drawing only when die cut
    expect(await refusal(make(sheet.id, 'coating_plate'))).toBe(`No artwork on ${sheet.number} has a coating that needs its own plate (as Drip Off)`);
    const die = await one(sheet.id, 'dieDrawing');
    expect([die.kind, die.machine, die.rows.map((r) => r.artworkNumber), die.details]).toEqual(['die_drawing', null, [b.awNumber], { kind: 'die_drawing', reference: null, revisions: [] }]);
    const foils = await make(sheet.id, 'foils');
    expect(foils.steps.map((s) => [s.artworkId, s.artwork?.number, s.details])).toEqual([[b.aw, b.awNumber, {
      kind: 'foils', front: { on: true, colours: ['Gold'], description: null }, back: { on: false, colours: [], description: null },
    }]]);
    expect((await one(sheet.id, 'emboss')).artworkId).toBe(b.aw);
    expect(await refusal(make(sheet.id, 'foils'))).toBe(`Every artwork on ${sheet.number} with foils already has its step: ${b.awNumber} already has ${foils.steps[0].number} (pending)`);
    expect(await refusal(make(sheet.id, 'lamination'))).toBe('The process is one of: printing_plate, coating_plate, die_drawing, foils, emboss');

    // The sheet → its steps (processed_as); a coating plate for a sheet with Drip Off
    const sheetFlow = await inT((ctx) => app.get(DocumentService).flow(ctx, sheet.id));
    expect(sheetFlow.filter((f) => f.depth === 1 && f.docType === 'PS').map((f) => [f.label, f.relation])).toEqual([
      [plate.number, 'processed_as'], [die.number, 'processed_as'], [foils.steps[0].number, 'processed_as'], [`PS-${year()}-0004`, 'processed_as'],
    ]);
    const c = await order({ productId: t.product3 }, { processSide: 'both', front: { colors: cmyk }, back: { colors: { k: true }, coatingIds: [t.dripOff] } });
    const coated = await plan([{ artworkId: c.aw, ups: 4, productionQty: 10000 }], { machineName: 'Komori' });
    expect(await one(coated.id, 'coating-plate')).toMatchObject({ kind: 'coating_plate', machine: null, details: { kind: 'coating_plate', plates: 1, colourCode: null, extras: [] } });
    expect(await refusal(make(coated.id, 'die_drawing'))).toBe(`No artwork on ${coated.number} is die cut: it needs no die drawing`);
    expect(await refusal(make(coated.id, 'foils'))).toBe(`No artwork on ${coated.number} has foils`);
  });

  test('one open per sheet and kind: cancelled (with a reason) a new one may follow; reinstated only while no other is open', async () => {
    const a = await order();
    const sheet = await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }]);
    const first = await one(sheet.id, 'printing_plate');
    expect(await refusal(make(sheet.id, 'printing_plate'))).toBe(`${sheet.number} already has ${first.number} (pending) for its printing plate`);
    expect(await refusal(cancel(first.id, ' '))).toBe(`A reason is required to cancel ${first.number}`);
    expect(await refusal(cancel(first.id, 'no'))).toBe(`The reason to cancel ${first.number} needs at least 5 characters`);
    expect((await cancel(first.id, 'wrong plate size')).cancelReason).toBe('wrong plate size');
    const second = await one(sheet.id, 'printing_plate');
    const reinstate = (id: string) => inT((ctx) => steps().reinstate(ctx, id, 'plate size was right'));
    expect(await refusal(reinstate(first.id))).toBe(`Can't reinstate ${first.number}: ${second.number} (pending) is the open printing plate step on ${sheet.number}`);
    expect(await refusal(reinstate(second.id))).toBe(`Can't reinstate ${second.number}: it is pending`);
    await cancel(second.id, 'made twice');
    expect(await reinstate(first.id)).toMatchObject({ status: 'pending', cancelReason: null });
    // Two at the same moment on a new sheet: one step
    const other = await plan([{ artworkId: (await order({ productId: t.product2 })).aw, ups: 4, productionQty: 10000 }]);
    const both = await Promise.all([1, 2].map(() => refusal(make(other.id, 'printing_plate'))));
    expect(both.filter((x) => x === null)).toHaveLength(1);
    expect(both.find((x) => x !== null)).toMatch(new RegExp(`^${other.number} already has PS-\\d{4}-\\d{4} \\(pending\\) for its printing plate$`));
  });

  test('a Job Sheet edit never revives or rewrites a cancelled step; an ArtWork taken off cancels its open foils and emboss steps', async () => {
    const a = await order();
    const b = await fullOrder({ productId: t.product2 });
    const sheet = await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }, { artworkId: b.aw, ups: 2, productionQty: 10000 }]);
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
    // A taken off the sheet: B stays; then B taken off: its open foils step is cancelled, its cancelled emboss step left as it was
    await inT((ctx) => sheets().update(ctx, sheet.id, { rows: [{ artworkId: b.aw, ups: 2, productionQty: 10000 }] }));
    expect((await get(foils.id)).status).toBe('pending');
    await inT((ctx) => sheets().update(ctx, sheet.id, { rows: [{ artworkId: a.aw, ups: 4, productionQty: 10000 }], reason: 'B printed alone' }));
    expect(await get(foils.id)).toMatchObject({ status: 'cancelled', cancelReason: `${b.awNumber} is no longer on ${sheet.number}`, artwork: { number: b.awNumber, onSheet: false } });
    expect(await rowOf(emboss.id)).toEqual(before.emboss);
    expect([await changes(die.id), await changes(emboss.id), await changes(plate.id)]).toEqual([logged.die, logged.emboss, logged.plate]);
    expect(await refusal(inT((ctx) => steps().reinstate(ctx, foils.id)))).toBe(`Can't reinstate ${foils.number}: ${b.awNumber} is no longer on ${sheet.number}`);
    expect(await refusal(make(sheet.id, 'foils'))).toBe(`No artwork on ${sheet.number} has foils`);
    // Making the steps again makes new ones; the cancelled stay cancelled
    await inT((ctx) => sheets().update(ctx, sheet.id, { rows: [{ artworkId: a.aw, ups: 4, productionQty: 10000 }, { artworkId: b.aw, ups: 2, productionQty: 10000 }] }));
    const again = await one(sheet.id, 'die_drawing');
    expect([again.status, (await get(die.id)).status]).toEqual(['pending', 'cancelled']);
  });
});

describe('an order\'s quantity change', () => {
  test('a batch the order drops takes its ArtWork off a pending sheet: its open foils step is cancelled', async () => {
    const d = await fullOrder({ quantity: undefined, batchRequired: true, batches: [{ name: 'D1', quantity: 6000 }, { name: 'D2', quantity: 4000 }] });
    const [d1, d2] = (await inT((ctx) => app.get(OrdersService).get(ctx, d.order.id))).batches;
    const sheet = await plan([{ artworkId: d.aw, batches: [{ batchId: d2.id, ups: 2, productionQty: 4000 }] }]);
    const foils = await one(sheet.id, 'foils');
    await inT((ctx) => flow().updateQuantity(ctx, d.sobId, { quantity: 6000, reason: 'client dropped D2', batches: [{ id: d1.id, name: 'D1', quantity: 6000 }] }));
    expect((await inT((ctx) => sheets().get(ctx, sheet.id))).rows).toEqual([]);
    expect(await get(foils.id)).toMatchObject({ status: 'cancelled', cancelReason: `${d.awNumber} is no longer on ${sheet.number}` });
  });
});

describe('sent to the vendor', () => {
  test('only to someone with an email, with the file (a plate\'s a CDR or PDF); one hashed link per recipient; the event for the mailer', async () => {
    const a = await order();
    const sheet = await plan([{ artworkId: a.aw, ups: 4, productionQty: 10000 }]);
    const plate = await one(sheet.id, 'printing_plate');
    expect(await refusal(send(plate.id, { sendToVendor: false }))).toBe('Choose who it goes to: the vendor and / or manual emails');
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
  });
});

describe('done, the designer\'s decision, cancel', () => {
  test('marked done once sent (not a die drawing); a die drawing decided by the designer only after the response; a correction sent again; approved', async () => {
    const b = await fullOrder();
    const sheet = await plan([{ artworkId: b.aw, ups: 6, productionQty: 10000 }]);
    const plate = await one(sheet.id, 'printing_plate');
    expect(await refusal(inT((ctx) => steps().markDone(ctx, plate.id, {})))).toBe(`Can't mark done ${plate.number}: it is pending`);
    await send(plate.id);
    expect((await inT((ctx) => steps().markDone(ctx, plate.id, {}))).status).toBe('done');
    expect(await refusal(inT((ctx) => steps().review(ctx, plate.id, { action: 'Approved' })))).toBe(`Only a die drawing is approved by the designer: mark ${plate.number} done instead`);

    const die = await one(sheet.id, 'die_drawing');
    const decide = (input: Record<string, unknown>) => inT((ctx) => steps().review(ctx, die.id, input), 'designer');
    const sent = await inT((ctx) => steps().send(ctx, die.id, { supplierId: t.ajanta, sendToVendor: true, fileUrl: DRIVE, fileName: 'die.cdr', emailRecipients: { sendToManual: true, manualEmail: 'hetnpatel2004+cc-parthoffset-in@gmail.com' } }), 'designer');
    expect(await refusal(decide({ action: 'Approved' }))).toBe(`The designer decides on ${die.number} only after the vendor's response (it is sent)`);
    expect(await refusal(inT((ctx) => steps().markDone(ctx, die.id, {})))).toBe(`A die drawing is finished by the designer's approval after the vendor's response, not marked done (${die.number})`);
    await respond(tokenOf(sent.links), { answer: 'ready', message: 'Drawing attached', attachmentUrl: 'https://files.example/die-v1.pdf' });
    expect(await refusal(decide({ action: 'Need Corrections' }))).toBe(`A reason is required to ask for corrections on ${die.number}`);
    const corrected = await decide({ action: 'Need Corrections', comments: 'Tuck flap 2 mm longer', fileUrl: 'https://files.example/die-marked.pdf' });
    expect([corrected.status, corrected.plateStatus, corrected.rounds[0].review]).toEqual(['correction_required', 'Need Corrections', expect.objectContaining({ decision: 'correction_required', comments: 'Tuck flap 2 mm longer', decidedBy: t.users.designer.id })]);
    const event = (await owner.query(`select payload from outbox_events where type = 'PS.designer_action'`)).rows[0].payload;
    expect([event.decision, event.comments, event.recipients]).toEqual(['correction_required', 'Tuck flap 2 mm longer', [{ email: 'patelaryan2707+orders-ajantaplates-in@gmail.com', kind: 'vendor' }, { email: 'hetnpatel2004+cc-parthoffset-in@gmail.com', kind: 'manual' }]]);
    // The vendor sees the decision; answers come with the corrected request's new link
    expect((await view(tokenOf(sent.links))).body.data).toMatchObject({ review: { decision: 'correction_required', comments: 'Tuck flap 2 mm longer' }, link: { canRespond: false } });
    expect((await respond(tokenOf(sent.links))).body.message).toBe(`The designer asked for corrections on ${die.number}: the corrected request comes with a new link`);
    expect(await refusal(decide({ action: 'Approved' }))).toBe(`The designer decides on ${die.number} only after the vendor's response (it is correction required)`);
    const again = await inT((ctx) => steps().send(ctx, die.id, { sendToVendor: true, fileUrl: 'https://files.example/die-v2.pdf', requirements: 'Tuck flap 2 mm longer' }), 'designer');
    expect([again.step.status, again.step.currentRound, (await view(tokenOf(sent.links))).status]).toEqual(['sent', 2, 404]);
    await respond(tokenOf(again.links), { answer: 'ready', message: 'Corrected' });
    const approved = await decide({ action: 'Approved', comments: 'Go ahead' });
    expect([approved.status, approved.plateStatus, approved.rounds.map((r) => r.review?.decision)]).toEqual(['approved', 'Approved', ['correction_required', 'approved']]);
    expect(await refusal(cancel(die.id))).toBe(`Can't cancel ${die.number}: it is approved`);
    expect(await refusal(decide({ action: 'Rejected', comments: 'too late' }))).toBe(`The designer decides on ${die.number} only after the vendor's response (it is approved)`);
  });

  test('a rejected die drawing goes to another vendor; cancel from any open status stops the links; reinstated it starts again at pending', async () => {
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
    expect([back.status, back.currentRound, back.rounds[1].links[0].revokedReason]).toEqual(['pending', 2, 'cancelled']);
    expect((await view(tokenOf(second.links))).body).toEqual(NOT_VALID);
  });
});

describe('the Job Sheet and the Job Card', () => {
  test('steps never hold the Job Card up and are shown with it; the sheet waits for its open steps before it is cancelled', async () => {
    const b = await fullOrder();
    const sheet = await plan([{ artworkId: b.aw, ups: 6, productionQty: 10000 }]);
    const plate = await one(sheet.id, 'printing_plate');
    await send(plate.id);
    const foils = await one(sheet.id, 'foils');
    await setStatus(b.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, sheet.id));
    const card = await inT((ctx) => app.get(JobCardService).generate(ctx, { jobSheetId: sheet.id }));
    const shown = (await http().get(`/admin/process-steps/by-card/${card.id}`).set(as('planner'))).body.data;
    expect(shown).toMatchObject({ jobCardId: card.id, jobCardNumber: card.number, sheetId: sheet.id, sheetNumber: sheet.number, jobCards: [{ id: card.id, status: 'open' }] });
    expect(shown.steps.map((s: { number: string; kind: string; status: string; plateStatus: string; supplierName: string | null }) => [s.number, s.kind, s.status, s.plateStatus, s.supplierName])).toEqual([
      [plate.number, 'printing_plate', 'sent', 'Sent to Vendor', 'Ajanta Plates'], [foils.number, 'foils', 'pending', 'Not Sent', null],
    ]);
    expect(shown.needs.map((n: { kind: string; needed: boolean; open: string[] }) => [n.kind, n.needed, n.open])).toEqual([
      ['printing_plate', true, [plate.number]], ['coating_plate', false, []], ['die_drawing', true, []], ['foils', true, [foils.number]], ['emboss', true, []],
    ]);
    expect((await http().get(`/admin/process-steps/by-sheet/${sheet.id}`).set(as('planner'))).body.data.steps).toHaveLength(2);
    expect((await get(plate.id)).jobCards).toEqual([{ id: card.id, number: card.number, status: 'open' }]);
    // The card completes while the plate is still at the vendor
    expect((await inT((ctx) => app.get(JobCardService).complete(ctx, card.id))).status).toBe('complete');
    // The sheet goes back or is cancelled only once its open steps are dealt with (the current app deleted them with it)
    const o = await fullOrder({ productId: t.product2 });
    const other = await plan([{ artworkId: o.aw, ups: 6, productionQty: 10000 }]);
    const die = await one(other.id, 'die_drawing');
    await setStatus(o.aw, 'approved');
    await inT((ctx) => sheets().complete(ctx, other.id));
    expect(await refusal(inT((ctx) => sheets().reopen(ctx, other.id, 'UPS to change')))).toBe(`Can't reopen ${other.number}: ${die.number} (pending) is still open. Deal with it first.`);
    expect(await refusal(inT((ctx) => sheets().cancel(ctx, other.id, 'job dropped')))).toBe(`Can't cancel ${other.number}: ${die.number} (pending) is still open. Deal with it first.`);
    await cancel(die.id, 'job dropped');
    expect((await inT((ctx) => sheets().cancel(ctx, other.id, 'job dropped'))).status).toBe('cancelled');
    expect(await refusal(inT((ctx) => steps().reinstate(ctx, die.id)))).toBe(`Can't reinstate ${die.number}: ${other.number} is cancelled`);
    expect(await refusal(make(other.id, 'printing_plate'))).toBe(`${other.number} is cancelled: no process steps are made from it`);
  });
});

describe('reusable tools', () => {
  test('a die drawing approved registers its offset die; a repeat order of the product reuses it (at its UPS), or a new one is made after all', async () => {
    const first = await fullOrder({ artworkNumber: 'PNT-40' });
    const sheet = await plan([{ artworkId: first.aw, ups: 6, productionQty: 10000 }]);
    const die = await one(sheet.id, 'die_drawing');
    const register = (id: string, input: Record<string, unknown> = { code: 'OD-101', dieType: 'Flatbed' }, by = 'admin') => inT((ctx) => steps().registerTool(ctx, id, input), by);
    expect(await refusal(register(die.id))).toBe(`${die.number} is pending: its tool is registered once it is approved`);
    const sent = await inT((ctx) => steps().send(ctx, die.id, { supplierId: t.ajanta, sendToVendor: true, fileUrl: 'https://files.example/die.pdf' }));
    await respond(tokenOf(sent.links));
    await inT((ctx) => steps().review(ctx, die.id, { action: 'Approved' }));
    const { step, tool } = await register(die.id);
    expect(tool).toMatchObject({
      kind: 'offset_die', code: 'OD-101', name: 'Offset Die for Pantop 40 carton', productId: t.product, artworkNumber: 'PNT-40', clientId: t.client, supplierId: t.ajanta, ups: 6,
      dieType: 'Flatbed', sourceStepId: die.id, status: 1,
    });
    expect(step.tool).toMatchObject({ id: tool.id, code: 'OD-101' });
    expect(await refusal(register(die.id, { code: 'OD-102' }))).toBe(`${die.number} already has its tool OD-101`);

    // A repeat order of the design, at the same UPS: its die drawing reuses OD-101 (no vendor)
    const repeat = await fullOrder({ artworkKind: 'repeat', artworkNumber: 'PNT-40' });
    const sheet2 = await plan([{ artworkId: repeat.aw, ups: 6, productionQty: 10000 }]);
    const reused = await make(sheet2.id, 'die_drawing');
    expect([reused.steps[0].status, reused.steps[0].plateStatus, reused.steps[0].tool?.code, reused.notes]).toEqual(['reused', 'Reused', 'OD-101', [`${reused.steps[0].number}: repeat order, Offset Die OD-101 reused`]]);
    // Reused is finished: no second die drawing for the sheet is open; the user may still want a new die
    expect(await refusal(send(reused.steps[0].id))).toBe(`Can't send ${reused.steps[0].number}: it is reused`);
    const fresh = await inT((ctx) => steps().makeNew(ctx, reused.steps[0].id, 'old die worn'));
    expect([fresh.status, fresh.toolId]).toEqual(['pending', null]);
    expect((await inT((ctx) => steps().reuse(ctx, fresh.id, { toolId: tool.id, reason: 'die checked, fine' }))).status).toBe('reused');

    // At another UPS the die won't do: a new one, and why
    const repeat2 = await fullOrder({ artworkKind: 'repeat', artworkNumber: 'PNT-40' });
    const sheet3 = await plan([{ artworkId: repeat2.aw, ups: 4, productionQty: 10000 }]);
    const notReused = await make(sheet3.id, 'die_drawing');
    expect([notReused.steps[0].status, notReused.notes]).toEqual(['pending', [`${notReused.steps[0].number}: Repeat order, but OD-101 has 6 UPS and this prints 4: a new offset die is needed`]]);
    expect(await refusal(inT((ctx) => steps().reuse(ctx, notReused.steps[0].id, { toolId: tool.id })))).toBe(`OD-101 has 6 UPS and ${notReused.steps[0].number} prints 4`);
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
    await inT((ctx) => steps().markDone(ctx, foils.id, { note: 'block received' }));
    const { tool } = await inT((ctx) => steps().registerTool(ctx, foils.id, { code: 'FB-7', ups: null }));
    expect([tool.kind, tool.ups, tool.productId]).toEqual(['foils_block', null, t.product]);
    const repeat = await fullOrder({ artworkKind: 'repeat', artworkNumber: 'PNT-40' });
    const sheet = await plan([{ artworkId: repeat.aw, ups: 2, productionQty: 10000 }]);
    expect((await one(sheet.id, 'foils')).tool?.code).toBe('FB-7');
    const emboss = await one(sheet.id, 'emboss');
    expect(emboss.status).toBe('pending');
    expect(await refusal(inT((ctx) => steps().reuse(ctx, emboss.id, { toolId: tool.id })))).toBe(`FB-7 is a foils block: ${emboss.number} needs a emboss block`);
    const plate = await one(sheet.id, 'printing_plate');
    expect(await refusal(inT((ctx) => steps().reuse(ctx, plate.id, { toolId: tool.id })))).toBe(`A printing plate has no reusable tool (${plate.number})`);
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
    expect((await http().post(`/admin/process-steps/${id}/reinstate`).set(as('plates')).send({})).body.data.status).toBe('pending');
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
    // Files stay the file types' (MR, RFQ, PO)
    expect((await http().get(`/admin/documents/${plate.id}/files`).set(as('plates'))).body.message).toBe('Files are kept only for MR, RFQ, PO');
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
