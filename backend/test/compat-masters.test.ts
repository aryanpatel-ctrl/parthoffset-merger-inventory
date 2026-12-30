/**
 * The compatibility layer's masters (src/compat/inventory/masters), over HTTP under /compat/admin: the current app's
 * /supplier, /vendor, /paper and /ink-and-chemical routes (main:backend/modules/master) on the platform's supplier master
 * and item master, in the current app's shapes, words and codes, as the journey specs and inventory forms call them
 * (POST /supplier, PUT /supplier/:id, the dropdowns, by-item-types, the lists MasterDataContext preloads).
 */
import type { INestApplication } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { NO_PERMISSION } from '../src/compat/compat-http';
import { legacyId } from '../src/compat/compat-ids';
import { Ctx, DbService } from '../src/db/db.service';
import { machines, users as usersTable } from '../src/db/schema';
import { SettingsService } from '../src/core/settings/settings.service';
import { AuthService } from '../src/modules/auth/auth.service';
import { RolesService } from '../src/modules/users/roles.service';
import { UsersService } from '../src/modules/users/users.service';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let admin: string;
let adminUser: { id: string; name: string };
const L = (uuid: string) => legacyId(uuid) as string;
const HEX24 = /^[0-9a-f]{24}$/;

const as = (token: string) => ({
  get: (path: string) => http().get(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`),
  post: (path: string, body: object = {}) => http().post(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
  put: (path: string, body: object = {}) => http().put(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
});

/** A user holding only these platform rights, in a role of its own (as the browser-test server's /create-user) */
const userWith = async (name: string, permissions: string[]) => {
  const db = app.get(DbService);
  const auth = app.get(AuthService);
  const who = await auth.principal(admin);
  const made = await db.inContext({ tenantId: who.tenantId, userId: who.userId }, async (ctx) => {
    const role = await app.get(RolesService).create(ctx, who, { name: `Role of ${name}`, permissions });
    const slug = name.toLowerCase().replace(/[^a-z]+/g, '');
    return app.get(UsersService).create(ctx, who, { name, userName: slug, email: `patelaryan2707+s2-masters-${slug}@gmail.com`, roles: [{ roleId: role.id }] });
  });
  return db.forTenant(who.tenantId, async (tx) => {
    const [u] = await tx.select({ id: usersTable.id, tokenVersion: usersTable.tokenVersion }).from(usersTable).where(eq(usersTable.id, made.id)).limit(1);
    return (await auth.openSession(tx, who.tenantId, u)).accessToken;
  });
};

beforeAll(async () => {
  ({ app, http } = await startApp());
  const reset = (await http().post('/__test/reset')).body;
  admin = reset.token;
  adminUser = reset.user;
});

afterAll(async () => {
  await app.close();
});

describe('suppliers', () => {
  const ids: Record<string, string> = {};

  test('POST /supplier as the journey specs send it: 201, the current Supplier document', async () => {
    const res = await as(admin).post('/supplier', { supplierName: 'Undo Traders', itemTypes: ['other'], state: { name: 'Gujarat' }, gstRegistrationType: 'unregistered', status: 1 });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: true, message: 'Supplier created successfully' });
    expect(res.body.data).toMatchObject({
      supplierCode: 'SUP0001', supplierName: 'Undo Traders', itemTypes: ['other'], gstRegistrationType: 'unregistered', gstNo: null, status: 1,
      country: { name: 'India', iso2: 'IN' }, state: { name: 'Gujarat', iso2: 'GJ' }, createdBy: { _id: L(adminUser.id), name: adminUser.name },
    });
    expect(res.body.data._id).toMatch(HEX24);
    ids.undo = res.body.data._id;
  });

  test('a GSTIN with a wrong check character is refused (400, the platform\'s words); a valid one gives PAN and state code', async () => {
    // The journey specs' 24AAACA1234A1Z5 / 27AAACB1234B1Z5 / 24AAACO1234O1Z5 end with a wrong check character (Q / H / J)
    const bad = await as(admin).post('/supplier', { supplierName: 'Alpha Paper House', itemTypes: ['paper'], state: { name: 'Gujarat' }, gstRegistrationType: 'registered', gstNo: '24AAACA1234A1Z5', status: 1 });
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ status: false, message: 'GSTIN 24AAACA1234A1Z5 has a wrong check character: check it for a typing mistake', errorCode: 'ERR_2001' });
    const good = await as(admin).post('/supplier', { supplierName: 'Alpha Paper House', itemTypes: ['paper'], state: { name: 'Gujarat' }, gstRegistrationType: 'registered', gstNo: '24AAACA1234A1ZQ', status: 1 });
    expect(good.status).toBe(201);
    expect(good.body.data).toMatchObject({ supplierCode: 'SUP0002', gstNo: '24AAACA1234A1ZQ', pan: 'AAACA1234A', stateCode: '24' });
    ids.alpha = good.body.data._id;
    const twice = await as(admin).post('/supplier', { supplierName: 'Alpha Again', gstRegistrationType: 'registered', gstNo: '24AAACA1234A1ZQ' });
    expect(twice.status).toBe(409);
    expect(twice.body.message).toBe('GSTIN 24AAACA1234A1ZQ is already supplier SUP0002 (Alpha Paper House): edit that one instead');
  });

  test('PUT /supplier/:id with one field (the rename of the point-in-time specs) changes that field only', async () => {
    const res = await as(admin).put(`/supplier/${ids.alpha}`, { supplierName: 'Alpha Paper House Pvt Ltd' });
    expect(res.status).toBe(200);
    expect(res.body.message).toBe('Supplier updated successfully');
    expect(res.body.data).toMatchObject({ _id: ids.alpha, supplierName: 'Alpha Paper House Pvt Ltd', gstNo: '24AAACA1234A1ZQ', state: { name: 'Gujarat', iso2: 'GJ' }, itemTypes: ['paper'] });
  });

  test('the form\'s whole body back (location objects, contact fields, WhatsApp consent) saves; GET /:id answers it', async () => {
    const loaded = (await as(admin).get(`/supplier/${ids.undo}`)).body;
    expect(loaded.message).toBe('Supplier fetched successfully');
    const res = await as(admin).put(`/supplier/${ids.undo}`, {
      ...loaded.data, mailingName: 'Undo Traders LLP', phoneNo: '9876543210', officeAddress: 'GIDC, Vatva', city: { id: 'Ahmedabad', name: 'Ahmedabad' }, pincode: '382445',
      concernPersonName: 'Ravi', concernPersonPhoneNo: '9876500000', email: 'patelaryan2707+s2-undo@gmail.com', whatsappNumber: '+91 98765 43210', whatsappConsent: { given: true },
      editReasons: 'details from the supplier',
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      mailingName: 'Undo Traders LLP', phoneNo: '9876543210', officeAddress: 'GIDC, Vatva', address: 'GIDC, Vatva', city: { id: 'Ahmedabad', name: 'Ahmedabad' }, pincode: '382445',
      concernPersonName: 'Ravi', concernPersonPhoneNo: '9876500000', email: 'patelaryan2707+s2-undo@gmail.com', whatsappConsent: { given: true }, status: 1,
    });
    expect((await as(admin).get('/supplier/ffffffffffffffffffffffff')).body).toEqual({ status: false, message: 'Supplier not found', errorCode: 'ERR_3001' });
  });

  test('dropdown: active rows as a plain array by name; ?search word by word, ?ids, ?status=all; Cancel and Revoke from the lists', async () => {
    ids.beta = (await as(admin).post('/supplier', { supplierName: 'Beta Inks', itemTypes: ['ink'], gstRegistrationType: 'unregistered' })).body.data._id;
    const names = (res: { body: { data: { supplierName: string }[] } }) => res.body.data.map((s) => s.supplierName);
    const all = await as(admin).get('/supplier/dropdown');
    expect(all.body.message).toBe('Suppliers fetched for dropdown');
    expect(names(all)).toEqual(['Alpha Paper House Pvt Ltd', 'Beta Inks', 'Undo Traders']);
    expect(names(await as(admin).get('/supplier/dropdown?search=house%20alpha&limit=20'))).toEqual(['Alpha Paper House Pvt Ltd']);
    expect(names(await as(admin).get('/supplier/dropdown?search=s2-undo&limit=20'))).toEqual(['Undo Traders']);
    expect(names(await as(admin).get(`/supplier/dropdown?ids=${ids.undo},${ids.beta}&limit=2`))).toEqual(['Undo Traders', 'Beta Inks']);

    const cancel = await as(admin).put(`/supplier/${ids.beta}`, { status: 3, editReasons: 'duplicate', cancelReason: 'duplicate' });
    expect(cancel.body.data.status).toBe(0);
    expect(names(await as(admin).get('/supplier/dropdown'))).toEqual(['Alpha Paper House Pvt Ltd', 'Undo Traders']);
    expect(names(await as(admin).get('/supplier/dropdown?status=all'))).toEqual(['Alpha Paper House Pvt Ltd', 'Beta Inks', 'Undo Traders']);
    const deleted = (await as(admin).get('/supplier/?page=1&limit=10&status=deleted&sort=-updatedAt')).body.data;
    expect(deleted.data.map((s: { supplierName: string }) => s.supplierName)).toEqual(['Beta Inks']);
    expect((await as(admin).put(`/supplier/${ids.beta}`, { status: 1, isRevoked: true })).body.data.status).toBe(1);
  });

  test('by-item-types: the suppliers of any of the types, by name, as a plain array', async () => {
    const res = await as(admin).get('/supplier/by-item-types?itemTypes=paper,ink&status=1');
    expect(res.status).toBe(200);
    expect(res.body.message).toBe('Suppliers fetched by item types');
    expect(res.body.data.map((s: { supplierName: string; itemTypes: string[] }) => [s.supplierName, s.itemTypes])).toEqual([['Alpha Paper House Pvt Ltd', ['paper']], ['Beta Inks', ['ink']]]);
    expect(res.body.data[0]).toMatchObject({ _id: ids.alpha, gstNo: '24AAACA1234A1ZQ', gstRegistrationType: 'registered', state: { name: 'Gujarat' } });
  });

  test('the list MasterDataContext preloads (?status=1&limit=1000) and the list page\'s query', async () => {
    const res = await as(admin).get('/supplier?status=1&limit=1000');
    expect(res.status).toBe(200);
    expect(res.body.message).toBe('Suppliers fetched successfully');
    expect(res.body.data.pagination).toEqual({ total: 3, page: 1, limit: 1000, totalPages: 1, hasNextPage: false, hasPrevPage: false });
    const page = (await as(admin).get('/supplier/?page=1&limit=10&search=alpha&searchFields=supplierName,email&sort=-updatedAt&status=all')).body.data;
    expect(page.data.map((s: { _id: string }) => s._id)).toEqual([ids.alpha]);
  });

  test('next-code and check-duplicates (same GSTIN blocks, unless it is the supplier being edited; a similar name warns)', async () => {
    expect((await as(admin).get('/supplier/next-code')).body).toEqual({ status: true, message: 'Next supplier ID generated successfully', data: { supplierCode: 'SUP0004' } });
    const dup = await as(admin).post('/supplier/check-duplicates', { gstNo: '24aaaca1234a1zq', supplierName: 'Alpha Paper House Ltd.' });
    expect(dup.status).toBe(200);
    expect(dup.body.message).toBe('Duplicate check');
    expect(dup.body.data.blocking).toEqual([{ field: 'gstNo', reason: 'Same GST No (24AAACA1234A1ZQ)', supplier: { _id: ids.alpha, supplierName: 'Alpha Paper House Pvt Ltd', supplierCode: 'SUP0002' } }]);
    const own = (await as(admin).post('/supplier/check-duplicates', { excludeId: ids.alpha, gstNo: '24AAACA1234A1ZQ' })).body.data;
    expect(own).toEqual({ blocking: [], warnings: [] });
    const similar = (await as(admin).post('/supplier/check-duplicates', { supplierName: 'Undo Traders Pvt. Ltd.' })).body.data;
    expect(similar.warnings.map((w: { reason: string; supplier: { _id: string } }) => [w.reason, w.supplier._id])).toEqual([['very similar name', ids.undo]]);
  });
});

describe('vendors (suppliers with the role tooling)', () => {
  test('POST /vendor makes a tooling supplier; /vendor lists only those, /supplier lists leave them out; PUT and next-code', async () => {
    const res = await as(admin).post('/vendor', { vendorName: 'Ajanta Plates', phoneNo: '9876543211', email: 'patelaryan2707+s2-ajanta@gmail.com', officeAddress: 'Naroda', status: 1 });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: true, message: 'Vendor created successfully' });
    expect(res.body.data).toMatchObject({ vendorCode: 'SUP0004', vendorName: 'Ajanta Plates', roles: ['tooling'], gstRegistrationType: 'unregistered', machineId: null, officeAddress: 'Naroda' });
    const vendor = res.body.data._id;
    const list = (await as(admin).get('/vendor?status=1&limit=1000')).body;
    expect(list.message).toBe('Vendors fetched successfully');
    expect(list.data.data.map((v: { vendorName: string }) => v.vendorName)).toEqual(['Ajanta Plates']);
    expect((await as(admin).get('/vendor/dropdown')).body.data.map((v: { _id: string }) => v._id)).toEqual([vendor]);
    expect((await as(admin).get('/supplier/dropdown?status=all')).body.data.map((s: { _id: string }) => s._id)).not.toContain(vendor);
    const edit = await as(admin).put(`/vendor/${vendor}`, { vendorName: 'Ajanta Plates Pvt Ltd', gstNo: '27AAACB1234B1ZH', state: { name: 'Maharashtra', iso2: 'MH' } });
    expect(edit.body.data).toMatchObject({ vendorName: 'Ajanta Plates Pvt Ltd', gstNo: '27AAACB1234B1ZH', gstRegistrationType: 'registered', state: { name: 'Maharashtra', iso2: 'MH' } });
    expect((await as(admin).get(`/vendor/${vendor}`)).body.message).toBe('Vendor fetched successfully');
    expect((await as(admin).get('/vendor/next-code')).body.data).toEqual({ vendorCode: 'SUP0005' });
  });
});

/** Work as the admin's tenant (settings and fixes the screens don't make) */
const inAdmin = async <T>(work: (ctx: Ctx) => Promise<T>) => {
  const who = await app.get(AuthService).principal(admin);
  return app.get(DbService).inContext({ tenantId: who.tenantId, userId: who.userId }, work);
};

describe('paper and ink & chemical (the item master)', () => {
  let paper: string;
  let ink: string;
  // The paper form asks its Paper Type (setting masters.paper_needs_type, on unless set)
  beforeAll(async () => { await as(admin).post('/paper-type', { name: 'Board Type' }); });

  test('POST /paper as the paper form sends it: an item of type paper named from its details, with its purchase units', async () => {
    const res = await as(admin).post('/paper', {
      paperType: 'Board Type', quality: 'Art Card', gsm: 300, mill: 'ITC', finish: 'Gloss', sizeWidth: '23.00 (584.20 mm)', sizeLength: '36.00 (914.40 mm)', isStandardPaper: 'Yes', hsnCode: '4810',
      purchaseRate: '8', purchaseRateUom: 'Sheets', reOrderQty: '1000', minimumStockLevel: '500', productGroupName: 'Board', purchaseUoms: [], status: '1',
    });
    expect(res.status).toBe(201);
    expect(res.body.message).toBe('Paper created successfully');
    expect(res.body.data).toMatchObject({
      code: 'PAP00001', name: 'Art Card - 300 GSM - ITC', quality: 'Art Card', gsm: 300, mill: 'ITC', sizeWidth: '23.00 (584.20 mm)', sizeLength: '36.00 (914.40 mm)',
      isStandardPaper: 'Yes', stockUom: 'Sheets', purchaseRate: 8, purchaseRateUom: 'Sheets', reOrderQty: 1000, minimumStockLevel: 500, productGroupName: null, status: 1,
    });
    expect(res.body.data.purchaseUoms.map((u: { uom: string }) => u.uom)).toEqual(['Kg', 'Ream']);
    paper = res.body.data._id;
    const missing = await as(admin).post('/paper', { quality: 'Maplitho' });
    expect(missing.status).toBe(400);
    expect(missing.body.message).toMatch(/^Paper details: gsm/);
  });

  test('paper dropdown: all, word by word (quality, GSM, size), ?ids; the list and :id; PUT keeps the details not sent', async () => {
    const dropdown = (q: string) => as(admin).get(`/paper/dropdown${q}`).then((r) => r.body.data.map((p: { _id: string }) => p._id));
    expect((await as(admin).get('/paper/dropdown')).body.message).toBe('Papers fetched for dropdown');
    expect(await dropdown('')).toEqual([paper]);
    expect(await dropdown('?search=art%20300%20gsm&limit=20')).toEqual([paper]);
    expect(await dropdown('?search=23x36&limit=20')).toEqual([paper]);
    expect(await dropdown('?search=maplitho&limit=20')).toEqual([]);
    expect(await dropdown(`?ids=${paper}&limit=1`)).toEqual([paper]);
    const list = (await as(admin).get('/paper?status=1&limit=1000')).body;
    expect(list.message).toBe('Papers fetched successfully');
    expect(list.data.data.map((p: { _id: string }) => p._id)).toEqual([paper]);
    expect((await as(admin).get(`/paper/${paper}`)).body.data).toMatchObject({ _id: paper, mill: 'ITC' });

    const edit = await as(admin).put(`/paper/${paper}`, { mill: 'JK', editReasons: 'mill changed' });
    expect(edit.body.message).toBe('Paper updated successfully');
    expect(edit.body.data).toMatchObject({ name: 'Art Card - 300 GSM - JK', quality: 'Art Card', gsm: 300, finish: 'Gloss', mill: 'JK', isStandardPaper: 'Yes' });
    expect((await as(admin).put(`/paper/${paper}`, { status: 3, cancelReason: 'mill stopped it' })).body.data.status).toBe(0);
    expect(await dropdown('')).toEqual([]);
    expect(await dropdown('?status=all')).toEqual([paper]);
    expect((await as(admin).get(`/ink-and-chemical/${paper}`)).body).toEqual({ status: false, message: 'InkAndChemical not found', errorCode: 'ERR_3001' });
  });

  test('ink & chemical: create with its item code, the list MasterDataContext preloads (limit 20000), the dropdown search', async () => {
    const res = await as(admin).post('/ink-and-chemical', {
      materialName: 'Process Cyan', itemCode: 'INK001', materialQuality: 'Premium', packing: '1 Kg tin', unitSymbol: 'Kg', supplierName: ids0(), purchaseRate: '450',
      purchaseUnit: 'Kg', estimatedRate: '440', reOrderQuantity: '5', minimumStockLevel: '2', productGroupName: 'Inks', status: '1',
    });
    expect(res.status).toBe(201);
    expect(res.body.message).toBe('Ink and chemical created successfully');
    expect(res.body.data).toMatchObject({ materialName: 'Process Cyan', itemCode: 'INK001', materialQuality: 'Premium', unitSymbol: 'Kg', stockUom: 'Kg', purchaseRate: 450, reOrderQuantity: 5, supplierName: null });
    ink = res.body.data._id;
    // Ink is Floor Inventory unless the master says otherwise; the mark is kept, and only its two words pass
    expect(res.body.data.stockSection).toBe('floor');
    expect((await as(admin).put(`/ink-and-chemical/${ink}`, { stockSection: 'store' })).body.data.stockSection).toBe('store');
    expect((await as(admin).get(`/ink-and-chemical/${ink}`)).body.data.stockSection).toBe('store');
    const wrong = await as(admin).put(`/ink-and-chemical/${ink}`, { stockSection: 'shelf' });
    expect([wrong.status, wrong.body.message]).toEqual([400, 'Inventory is one of: store, floor']);
    expect((await as(admin).put(`/ink-and-chemical/${ink}`, { stockSection: 'floor' })).body.data.stockSection).toBe('floor');
    const list = (await as(admin).get('/ink-and-chemical?status=1&limit=20000')).body.data;
    expect(list.pagination).toMatchObject({ total: 1, limit: 20000 });
    // The whole picker list, read at once: the list's rows in the list's order (by name)
    const picker = (await as(admin).get('/ink-and-chemical/dropdown')).body.data.map((i: { _id: string }) => i._id);
    expect(picker).toContain(ink);
    expect(picker).toEqual((list.data ?? list).map((i: { _id: string }) => i._id));
    expect((await as(admin).get('/ink-and-chemical/dropdown?limit=1')).body.data.map((i: { _id: string }) => i._id)).toEqual(picker.slice(0, 1));
    expect((await as(admin).get('/ink-and-chemical/dropdown?search=cyan%20premium&limit=20')).body.data.map((i: { _id: string }) => i._id)).toEqual([ink]);
    expect((await as(admin).get('/ink-and-chemical/?filter=' + encodeURIComponent(JSON.stringify({ _id: { $in: [ink] } })) + '&status=all')).body.data.data.map((i: { _id: string }) => i._id)).toEqual([ink]);
    const edit = await as(admin).put(`/ink-and-chemical/${ink}`, { density: '1.2', itemCode: 'INK001' });
    expect(edit.body.data).toMatchObject({ density: '1.2', materialQuality: 'Premium', itemCode: 'INK001' });
    expect((await as(admin).put(`/ink-and-chemical/${ink}`, { itemCode: 'INK002' })).body).toEqual({ status: false, message: 'An item\'s code can\'t change', errorCode: 'ERR_2001' });
  });
});

/** A supplier id the ink form sends (not kept on the platform's item) */
const ids0 = () => 'ffffffffffffffffffffffff';

describe('rights: the platform route\'s (the current app let any signed-in user read the lists and dropdowns)', () => {
  test('without supplier_read / item_read the lists and dropdowns are refused (403); with them they answer', async () => {
    const requester = await userWith('Ravi Requester', ['materialRequisition_read']);
    for (const path of ['/supplier?status=1&limit=1000', '/supplier/dropdown', '/vendor?status=1&limit=1000', '/paper/dropdown', '/ink-and-chemical?status=1&limit=20000']) {
      const res = await as(requester).get(path);
      expect([path, res.status, res.body.message]).toEqual([path, 403, NO_PERMISSION]);
    }
    const buyer = await userWith('Bina Buyer', ['supplier_read', 'item_read']);
    expect((await as(buyer).get('/supplier/by-item-types?itemTypes=paper&status=1')).status).toBe(200);
    expect((await as(buyer).get('/paper/dropdown?search=art')).status).toBe(200);
    expect((await as(buyer).post('/supplier', { supplierName: 'Not Allowed', gstRegistrationType: 'unregistered' })).status).toBe(403);
    expect((await as(buyer).get('/supplier/next-code')).status).toBe(403);
  });

  test('the pickers with item_pick / supplier_pick (every role, lead decision 2026-10-31): names and codes only; the full rows with the read right', async () => {
    await as(admin).post('/ink-and-chemical', { materialName: 'Pick Varnish', unitSymbol: 'Kg', materialQuality: 'Gloss' });
    await as(admin).post('/supplier', { supplierName: 'Pick Traders', itemTypes: ['ink'], state: { name: 'Gujarat' }, gstRegistrationType: 'unregistered', status: 1 });
    const picker = await userWith('Pia Picker', ['materialRequisition_create', 'item_pick', 'supplier_pick']);
    const ink = (await as(picker).get('/ink-and-chemical/dropdown?search=pick')).body.data;
    expect(ink.length).toBe(1);
    expect(Object.keys(ink[0]).sort()).toEqual(expect.arrayContaining(['_id', 'materialName']));
    expect(ink[0]).not.toHaveProperty('materialQuality');
    const sup = (await as(picker).get('/supplier/dropdown?search=pick')).body.data;
    expect(sup.map((r: { supplierName: string }) => r.supplierName)).toEqual(['Pick Traders']);
    expect(sup[0]).not.toHaveProperty('email');
    // The app shell's preload list (lead decision 2026-11-01): with the pick right only, active rows' names and codes;
    // the Deleted tab and the full records still need the read right
    const preload = (await as(picker).get('/ink-and-chemical?status=1&limit=20000')).body.data.data;
    expect(preload.map((r: { materialName: string }) => r.materialName)).toContain('Pick Varnish');
    expect(preload[0]).not.toHaveProperty('materialQuality');
    expect((await as(picker).get('/ink-and-chemical?status=deleted')).status).toBe(403);
    expect((await as(picker).get(`/ink-and-chemical/${ink[0]._id}`)).status).toBe(403);
    // The platform's own pickers
    const items = await http().get('/admin/items/pick?q=pick').set('Authorization', `Bearer ${picker}`);
    expect(items.body.data).toEqual([expect.objectContaining({ name: 'Pick Varnish', itemType: 'ink' })]);
    expect(Object.keys(items.body.data[0]).sort()).toEqual(['code', 'id', 'itemType', 'name', 'stockUom']);
    const suppliers = await http().get('/admin/suppliers/pick?q=pick').set('Authorization', `Bearer ${picker}`);
    expect(Object.keys(suppliers.body.data[0]).sort()).toEqual(['code', 'id', 'name']);
  });

});

describe('the paper and ink forms\' reorder level and paper sizes (owner 2026-11-02 and 2026-11-03)', () => {
  test('a paper has its Paper Type (owner 2026-11-22): chosen by id or by name, shown back, changed, taken off; one the master has not is refused; an inactive one is not chosen', async () => {
    const fbb = (await as(admin).post('/paper-type', { name: 'FBB' })).body.data;
    const gbd = (await as(admin).post('/paper-type', { name: 'GBD', uncoated: false })).body.data;
    const map = (await as(admin).post('/paper-type', { name: 'Maplitho', uncoated: true })).body.data;
    expect(map.uncoated).toBe(true);
    const made = (await as(admin).post('/paper', { paperType: 'fbb', quality: 'Cyber XL', gsm: 350, mill: 'ITC', hsnCode: '4810', sizeWidth: '23', sizeLength: '36', status: '1' })).body.data;
    expect(made.paperType).toBe(fbb._id);
    expect((await as(admin).put(`/paper/${made._id}`, { paperType: gbd._id })).body.data.paperType).toBe(gbd._id);
    expect((await as(admin).put(`/paper/${made._id}`, { paperType: 'Silk Board' })).body).toMatchObject({ status: false, message: 'Paper type Silk Board is not in Master › Paper Type: add it there first' });
    await as(admin).put(`/paper-type/${map._id}`, { status: 0 });
    expect((await as(admin).put(`/paper/${made._id}`, { paperType: map._id })).body.message).toBe('Paper type Maplitho is inactive: choose an active one');
    // Taken off: refused while the factory asks it (setting masters.paper_needs_type), let once it is turned off
    expect((await as(admin).put(`/paper/${made._id}`, { paperType: '' })).body.message).toBe('Cyber XL - 350 GSM - ITC: choose its Paper Type (it says whether the paper is coated: its ink and coating are worked out from it)');
    await inAdmin((ctx) => app.get(SettingsService).set(ctx, 'masters.paper_needs_type', false));
    expect((await as(admin).put(`/paper/${made._id}`, { paperType: '' })).body.data.paperType).toBeNull();
    await inAdmin((ctx) => app.get(SettingsService).set(ctx, 'masters.paper_needs_type', true));
    // A new paper without it is refused too
    expect((await as(admin).post('/paper', { quality: 'Typeless Board', gsm: 300, mill: 'ITC', hsnCode: '4810', sizeWidth: '23', sizeLength: '36', status: '1' })).body.message).toMatch(/^Typeless Board.*: choose its Paper Type/);
  });

  test('the form\'s minimum stock level and reorder qty are the item\'s reorder level (one place, owner 2026-11-02): set, shown on the Reorder Levels page, edited from either, cleared', async () => {
    const levelOf = async (id: string) => (await as(admin).get('/inventory/reorder/rules')).body.data.data.find((r: { item: string }) => r.item === id) ?? null;
    // Made with a minimum: the reorder level is set (its quantity the form's)
    const made = (await as(admin).post('/paper', { paperType: 'Board Type', quality: 'Maplitho', gsm: 70, mill: 'JK', hsnCode: '4802', sizeWidth: '23', sizeLength: '36', minimumStockLevel: '2000', reOrderQty: '5000', status: '1' })).body.data;
    expect(await levelOf(made._id)).toMatchObject({ reorderLevel: 2000, reorderQty: 5000, leadTimeDays: 7 });
    // Changed on the Reorder Levels page: the form shows it
    const rule = await levelOf(made._id);
    await as(admin).put(`/inventory/reorder/rules/${rule._id}`, { reorderLevel: 2500, reorderQty: 6000, leadTimeDays: 3 });
    expect((await as(admin).get(`/paper/${made._id}`)).body.data).toMatchObject({ minimumStockLevel: 2500, reOrderQty: 6000 });
    // The form saved again as it was loaded: nothing changes; the minimum changed on the form: the level follows, its lead days kept
    await as(admin).put(`/paper/${made._id}`, { mill: 'JK', minimumStockLevel: 2500, reOrderQty: 6000 });
    expect(await levelOf(made._id)).toMatchObject({ reorderLevel: 2500, reorderQty: 6000, leadTimeDays: 3 });
    await as(admin).put(`/paper/${made._id}`, { minimumStockLevel: '3000' });
    expect(await levelOf(made._id)).toMatchObject({ reorderLevel: 3000, reorderQty: 6000, leadTimeDays: 3 });
    // Only a minimum, no quantity, on an item without a level: the level's quantity is the minimum
    const ink = (await as(admin).post('/ink-and-chemical', { materialName: 'Process Black', unitSymbol: 'Kg', hsnCode: '3215', minimumStockLevel: '4', status: '1' })).body.data;
    expect(await levelOf(ink._id)).toMatchObject({ reorderLevel: 4, reorderQty: 4 });
    // Cleared on the form: the level is removed; a minimum that is not a number is refused
    await as(admin).put(`/paper/${made._id}`, { minimumStockLevel: '' });
    expect(await levelOf(made._id)).toBeNull();
    expect((await as(admin).get(`/paper/${made._id}`)).body.data).toMatchObject({ minimumStockLevel: null, reOrderQty: null });
    expect((await as(admin).put(`/paper/${made._id}`, { minimumStockLevel: '-5' })).body.message).toBe('Minimum stock level must be a number of 0 or more');
  });

  test('a paper whose size comes in cm (owner 2026-11-03): kept in inches for every screen, shown in cm on its form, the same Kg conversion as the same sheet in inches', async () => {
    const cm = (await as(admin).post('/paper', { paperType: 'Board Type', quality: 'Gumming Sheet', gsm: 300, mill: 'ITC', hsnCode: '4810', sizeUnit: 'cm', sizeWidth: '58.42 (23.00 in)', sizeLength: '91.44', status: '1' })).body.data;
    expect(cm).toMatchObject({ sizeUnit: 'cm', sizeWidth: '23.00 (584.20 mm)', sizeLength: '36.00 (914.40 mm)' });
    const inch = (await as(admin).post('/paper', { paperType: 'Board Type', quality: 'Gumming Sheet', gsm: 300, mill: 'JK', hsnCode: '4810', sizeWidth: '23', sizeLength: '36', status: '1' })).body.data;
    const kg = (p: { purchaseUoms: { uom: string; conversionFactor: number }[] }) => p.purchaseUoms.find((u) => u.uom === 'Kg')?.conversionFactor;
    // 1 kg = 6.24 sheets of 23 × 36 in (58.42 × 91.44 cm) at 300 GSM: 100 sheets weigh 16.03 kg
    expect([kg(cm), kg(inch), inch.sizeUnit]).toEqual([6.239948, 6.239948, 'inch']);
    // Edited in cm: 60 × 90 cm; back to inches keeps the size and clears the unit
    const edited = (await as(admin).put(`/paper/${cm._id}`, { sizeWidth: '60', sizeLength: '90 (35.43 in)' })).body.data;
    expect(edited).toMatchObject({ sizeUnit: 'cm', sizeWidth: '23.62 (600.00 mm)', sizeLength: '35.43 (900.00 mm)' });
    expect((await as(admin).put(`/paper/${cm._id}`, { sizeUnit: 'inch' })).body.data).toMatchObject({ sizeUnit: 'inch', sizeWidth: '23.62 (600.00 mm)' });
  });
});

describe('the address forms\' lists from the platform (robustness check 2026-11-03: no outside website)', () => {
  test('countries, India\'s states, and a state\'s cities the clients and suppliers already have (each once)', async () => {
    const countries = (await as(admin).get('/location/countries')).body;
    expect([countries.status, countries.data.length, countries.data.find((c: { iso2: string }) => c.iso2 === 'IN')]).toEqual([true, 249, { name: 'India', iso2: 'IN' }]);
    expect((await as(admin).get('/location/states/IN')).body.data.find((s: { iso2: string }) => s.iso2 === 'GJ')).toEqual({ name: 'Gujarat', iso2: 'GJ' });
    await as(admin).post('/supplier', { supplierName: 'Geo Traders', itemTypes: ['other'], state: { name: 'Gujarat', iso2: 'GJ' }, city: { id: 'Vapi', name: 'Vapi' }, gstRegistrationType: 'unregistered', status: 1 });
    await as(admin).post('/supplier', { supplierName: 'Geo Traders Two', itemTypes: ['other'], state: { name: 'Gujarat', iso2: 'GJ' }, city: { id: 'vapi', name: 'vapi' }, gstRegistrationType: 'unregistered', status: 1 });
    const cities = (await as(admin).get('/location/cities/IN/GJ')).body.data;
    expect(cities.filter((c: { name: string }) => c.name.toLowerCase() === 'vapi')).toHaveLength(1);
    expect((await as(admin).get('/location/cities/IN/ZZ')).body.data).toEqual([]);
  });
});

describe('the Process Master (owner 2026-11-05)', () => {
  const vendor = async (vendorName: string) => (await as(admin).post('/vendor', { vendorName, phoneNo: '9876543212', email: 'patelaryan2707+jw@gmail.com', officeAddress: 'Naroda', status: 1 })).body.data;
  // Each made with its processes (owner 2026-11-21: never guessed from the typed type)
  const RUNS: Record<string, string[]> = { 'Printing Machine': ['printing'], 'Lamination Machine': ['lamination'], 'Die Cutting Machine': ['die_cut', 'die_cut_emboss'] };
  const machine = async (machineName: string, machineType: string) => (await as(admin).post('/machine', { machineName, machineType, operationKinds: RUNS[machineType] ?? [], maxColours: 4 })).body.data;
  const processes = async () => (await as(admin).get('/process-master')).body.data;
  const rowOf = async (code: string) => (await processes()).rows.find((r: { code: string }) => r.code === code);
  const save = (code: string, body: Record<string, unknown>) => as(admin).put(`/process-master/${code}`, body);

  test('one row per process: outsourced to job workers, inside on machines, by hand with neither; a vendor with a machine\'s name; the Machine master stays real machines', async () => {
    const press = await machine('Komori 640', 'Printing Machine');
    const laminator = await machine('Art Effect', 'Lamination Machine');
    const parth = await vendor('Parth Lamination Works');
    const nilkanth = await vendor('Nilkanth Lamination');
    const artEffect = await vendor('Art Effect');

    const start = await processes();
    expect(start.rows.map((r: { label: string }) => r.label)).toContain('Foil stamping');
    expect((await rowOf('printing')).machines.map((m: { name: string }) => m.name)).toContain('Komori 640');
    expect((await rowOf('printing')).normallyAt).toMatchObject({ kind: 'job' });

    // Lamination: our machine, outsourced too, normally to Nilkanth
    const lam = (await save('lamination', { machineIds: [laminator._id], jobWorkerIds: [parth._id, nilkanth._id], normallyAt: { kind: 'jobWorker', id: nilkanth._id } })).body.data;
    expect(lam).toMatchObject({ outsource: true, normallyAt: { kind: 'jobWorker', id: nilkanth._id } });
    expect(lam.machines.map((m: { name: string }) => m.name)).toEqual(['Art Effect']);
    expect(lam.jobWorkers.map((v: { name: string }) => v.name)).toEqual(['Nilkanth Lamination', 'Parth Lamination Works']);

    // A vendor with a machine's name takes the line "(outside)"; the one row says both
    const foil = (await save('foil', { jobWorkerIds: [artEffect._id], normallyAt: { kind: 'jobWorker', id: artEffect._id } })).body.data;
    expect(foil.jobWorkers).toEqual([expect.objectContaining({ name: 'Art Effect' })]);

    // Nothing named: done by hand in the factory, its plain place never on the Machine master
    const packing = (await save('packing', { normallyAt: { kind: 'factory' } })).body.data;
    expect(packing).toMatchObject({ outsource: false, machines: [], jobWorkers: [], normallyAt: { kind: 'factory' } });
    const list = (await as(admin).get('/machine?status=1&limit=100')).body.data;
    expect((list.data ?? list).map((m: { machineName: string }) => m.machineName).sort()).toEqual(['Art Effect', 'Komori 640']);
    const allPlaces = (await as(admin).get('/machine?status=1&limit=100&withOutside=1')).body.data;
    expect((allPlaces.data ?? allPlaces).map((m: { machineName: string }) => m.machineName).sort()).toEqual(['Art Effect', 'Art Effect (outside)', 'Komori 640', 'Nilkanth Lamination', 'Packing', 'Parth Lamination Works']);

    // Outsource taken off: back to the machine, the job worker's line gone
    const back = (await save('lamination', { machineIds: [laminator._id], jobWorkerIds: [], normallyAt: { kind: 'machine', id: laminator._id } })).body.data;
    expect(back).toMatchObject({ outsource: false, jobWorkers: [], normallyAt: { kind: 'machine', id: laminator._id } });
    // Given to a job worker later: the packing place stays only while it is used
    const outside = (await save('packing', { jobWorkerIds: [parth._id], normallyAt: { kind: 'jobWorker', id: parth._id } })).body.data;
    expect(outside).toMatchObject({ outsource: true, normallyAt: { kind: 'jobWorker', id: parth._id } });
    const after = (await as(admin).get('/machine?status=1&limit=100&withOutside=1')).body.data;
    expect((after.data ?? after).map((m: { machineName: string }) => m.machineName)).not.toContain('Packing');

    // Refused in words
    expect((await save('foil', { jobWorkerIds: [artEffect._id], normallyAt: { kind: 'jobWorker', id: parth._id } })).body.message).toBe('Foil stamping: it normally goes to a job worker of this process');
    expect((await save('dancing', {})).status).toBeGreaterThanOrEqual(400);
    expect((await as(admin).get('/vendor/' + parth._id)).body.data.roles).toEqual(['tooling', 'job_work']);
  });

  test('the two flags from the screen\'s checkboxes (MANUFACTURING-16): the press and the one default rework step', async () => {
    expect(await rowOf('printing')).toMatchObject({ isPress: true, defaultRework: false });
    expect(await rowOf('packing')).toMatchObject({ isPress: false, defaultRework: true });
    const coating = (await save('coating', { isPress: true, defaultRework: true, normallyAt: { kind: 'factory' } })).body.data;
    expect(coating).toMatchObject({ isPress: true, defaultRework: true });
    // The press flag says only when later tools may be made: its machine is still not chosen per job
    expect(coating.normallyAt).toEqual({ kind: 'factory' });
    // The rework tick moved: Packing lost it
    expect(await rowOf('packing')).toMatchObject({ defaultRework: false });
    expect((await save('coating', { isPress: 'yes' })).body.message).toBe('The press is true or false');
    await save('coating', { isPress: false });
    await save('packing', { defaultRework: true });
    expect(await rowOf('coating')).toMatchObject({ isPress: false, defaultRework: false });
  });

  test('a machine\'s department from the Department master by id (owner 2026-11-21): its name shown; an unknown one refused', async () => {
    const dept = (await as(admin).post('/department', { name: `Press dept ${Date.now() % 100000}`, status: 1 })).body.data;
    const made = (await as(admin).post('/machine', { machineName: 'Dept press', machineType: 'Offset press', operationKinds: ['printing'], maxColours: 4, departmentId: dept._id })).body.data;
    expect([made.departmentId, made.underDepartment, made.placeKind]).toEqual([dept._id, dept.name, 'machine']);
    expect((await as(admin).put(`/machine/${made._id}`, { departmentId: '0123456789abcdef01234567' })).status).toBe(404);
  });

  test('the Machine form\'s Processes It Does (owner 2026-11-19): none chosen, none (2026-11-21: never guessed from its type); chosen ones kept; a save without them keeps them; an unknown one refused', async () => {
    expect((await as(admin).post('/machine', { machineName: 'Typed only', machineType: 'Die Cutting Machine' })).body.data.operationKinds).toEqual([]);
    const made = await machine('Bobst 102', 'Die Cutting Machine');
    expect(made.operationKinds).toEqual(['die_cut', 'die_cut_emboss']);
    const chosen = (await as(admin).put(`/machine/${made._id}`, { operationKinds: ['emboss', 'die_cut'] })).body.data;
    expect(chosen.operationKinds).toEqual(['emboss', 'die_cut']);
    expect((await as(admin).put(`/machine/${made._id}`, { machineSpeed: '4000' })).body.data.operationKinds).toEqual(['emboss', 'die_cut']);
    expect((await rowOf('emboss')).machines.map((m: { name: string }) => m.name)).toContain('Bobst 102');
    expect((await as(admin).put(`/machine/${made._id}`, { operationKinds: ['dancing'] })).status).toBe(400);
  });

  test('one Process Master (owner 2026-11-19): a process added here, then its name, needs, machines and standard figures saved at once; a plant\'s figures taken off; made inactive and back; a built-in one stays active', async () => {
    const press = await machine('Heidelberg XL', 'Printing Machine');
    const made = await as(admin).post('/process-master', { label: 'Window patching', stage: 'piece' });
    expect([made.status, made.body.data]).toEqual([201, expect.objectContaining({ code: 'window_patching', builtIn: false, stage: 'piece', perSide: false, status: 1, standards: [] })]);
    const plantId = (await processes()).options.plants[0]._id;
    const saved = (await as(admin).put('/process-master/window_patching', {
      label: 'Window patching (PET)', needsMaterials: ['films'], machineIds: [press._id], normallyAt: { kind: 'machine', id: press._id },
      standards: [{ plantId: null, speedPerHour: 3000, makeReadyMinutes: 20 }, { plantId, speedPerHour: 3500, runningWastePct: 1.5, source: 'factory' }],
    })).body.data;
    expect(saved).toMatchObject({ label: 'Window patching (PET)', needsMaterials: ['films'], machines: [expect.objectContaining({ name: 'Heidelberg XL' })] });
    expect(saved.standards.map((f: { plantId: string | null; speedPerHour: number }) => [f.plantId === null ? 'every' : 'one', f.speedPerHour])).toEqual([['every', 3000], ['one', 3500]]);
    // The plant's row left out: taken off; a section not sent stays
    const fewer = (await as(admin).put('/process-master/window_patching', { standards: [{ plantId: null, speedPerHour: 3200 }] })).body.data;
    expect([fewer.standards.map((f: { speedPerHour: number }) => f.speedPerHour), fewer.machines.length, fewer.needsMaterials]).toEqual([[3200], 1, ['films']]);
    // What goes with its job work (owner 2026-12-26): rows at once; each checked; a section not sent stays
    const sends = await as(admin).put('/process-master/window_patching', { jobWorkSends: [{ description: 'Approved sample', quantity: 2, unit: 'Nos', mustReturn: true }, { description: 'Window film guide', quantity: 1 }] });
    expect([sends.status, sends.body.data.jobWorkSends]).toEqual([200, [{ description: 'Approved sample', quantity: 2, unit: 'Nos', mustReturn: true }, { description: 'Window film guide', quantity: 1, unit: 'Nos', mustReturn: true }]]);
    const bad = await as(admin).put('/process-master/window_patching', { jobWorkSends: [{ description: 'Approved sample', quantity: -1 }] });
    expect([bad.status, bad.body.message]).toEqual([400, 'Goes with job work row 1: how many is a number above 0 (at most 3 decimals)']);
    expect((await as(admin).put('/process-master/window_patching', { label: 'Window patching (PET)' })).body.data.jobWorkSends).toHaveLength(2);
    expect((await as(admin).put('/process-master/window_patching', { jobWorkSends: [] })).body.data.jobWorkSends).toEqual([]);
    // Inactive: out of the list unless asked; active again
    expect((await as(admin).post('/process-master/window_patching/status', { status: 0 })).body.data.status).toBe(0);
    expect((await processes()).rows.map((r: { code: string }) => r.code)).not.toContain('window_patching');
    expect((await as(admin).get('/process-master?all=1')).body.data.rows.find((r: { code: string }) => r.code === 'window_patching')).toMatchObject({ status: 0 });
    expect((await as(admin).post('/process-master/window_patching/status', { status: 1 })).body.data.status).toBe(1);
    const builtIn = await as(admin).post('/process-master/printing/status', { status: 0 });
    expect([builtIn.status, builtIn.body.message]).toEqual([400, 'Printing stays on the list: every job is printed']);
  });

  test('the factory\'s own process list (owner 2026-11-26): a built-in one renamed (blank: the platform\'s name again), taken off the list and back; the ones the flow needs stay on; a name taken refused', async () => {
    const named = (await save('sheeting', { label: 'Cutting' })).body.data;
    expect([named.label, named.platformLabel, named.staysOn]).toEqual(['Cutting', 'Sheeting', expect.stringContaining('printing sheets')]);
    const taken = await save('foil', { label: 'cutting' });
    expect([taken.status, taken.body.message]).toEqual([409, 'A process Cutting already exists']);
    expect((await as(admin).post('/process-master', { label: 'Cutting', stage: 'piece' })).body.message).toBe('A process Cutting already exists (built in)');

    const off = await as(admin).post('/process-master/folding/status', { status: 0 });
    expect([off.status, off.body.data.status]).toEqual([200, 0]);
    expect((await processes()).rows.map((r: { code: string }) => r.code)).not.toContain('folding');
    expect((await as(admin).get('/process-master?all=1')).body.data.rows.find((r: { code: string }) => r.code === 'folding')).toMatchObject({ status: 0, builtIn: true });
    const stays = await as(admin).post('/process-master/die_cut/status', { status: 0 });
    expect([stays.status, stays.body.message]).toEqual([400, 'Die-cut stays on the list: it makes the pieces of a die-cut job']);

    // Back as they were
    expect((await as(admin).post('/process-master/folding/status', { status: 1 })).body.data.status).toBe(1);
    expect((await save('sheeting', { label: '' })).body.data.label).toBe('Sheeting');
  });

  test('what a process needs before it can start (owner 2026-11-19): materials and tools on its row, saved with the rest, a custom type\'s too; refused in words', async () => {
    const keep = (r: { machines: { _id: string }[]; jobWorkers: { _id: string }[]; normallyAt: unknown }) => ({ machineIds: r.machines.map((m) => m._id), jobWorkerIds: r.jobWorkers.map((v) => v._id), normallyAt: r.normallyAt });
    const options = (await processes()).options;
    expect(options.materialTypes.map((t: { value: string }) => t.value)).toEqual(['paper', 'ink', 'films', 'packing', 'other']);
    expect(options.toolTypes.map((t: { label: string }) => t.label)).toEqual(['Printing plate', 'Coating plate', 'Die', 'Foils block', 'Emboss block', 'Spot UV film']);
    expect(await rowOf('printing')).toMatchObject({ needsMaterials: ['paper', 'ink'], needsTools: ['printing_plate'] });

    const die = await rowOf('die_cut');
    const saved = (await save('die_cut', { ...keep(die), needsMaterials: [], needsTools: ['emboss', 'die_drawing'] })).body.data;
    expect(saved).toMatchObject({ needsMaterials: [], needsTools: ['die_drawing', 'emboss'] });
    expect((await rowOf('die_cut')).machines).toEqual(die.machines);

    const wrong = await save('die_cut', { ...keep(die), needsMaterials: ['glue'] });
    expect([wrong.status, wrong.body.message]).toEqual([400, 'The materials a process needs: one of Paper, Ink & chemical, Films, Packing material, Other (not glue)']);

    const made = (await as(admin).post('/inventory/process-types', { label: 'Braille dots', stage: 'piece' })).body.data;
    expect(made.usesMaterial).toBe(false);
    await save('braille_dots', { ...keep(await rowOf('braille_dots')), needsMaterials: ['ink'], needsTools: [] });
    const listed = (await as(admin).get('/inventory/process-types')).body.data.find((t: { code: string }) => t.code === 'braille_dots');
    expect(listed).toMatchObject({ usesMaterial: true });
    expect(await rowOf('braille_dots')).toMatchObject({ needsMaterials: ['ink'], needsTools: [] });
  });
});

describe('master data rules (owner 2026-12-12: "master data is the main role, check it is very strong")', () => {
  test('a paper needs its sheet size and a press its colours in one pass (settings, on unless set); Master Data Check lists what still misses them, each opening its form', async () => {
    const noSize = await as(admin).post('/paper', { quality: 'Sizeless Board', gsm: 300, mill: 'ITC', hsnCode: '4810', status: '1' });
    expect([noSize.status, noSize.body.message]).toEqual([400, expect.stringMatching(/^Sizeless Board.*: give the sheet width and length \(the job's ink, coating and sheet checks are worked out from it\)$/)]);
    const press = await as(admin).post('/machine', { machineName: 'Colourless Press', machineType: 'Offset press', operationKinds: ['printing'] });
    expect(press.body.message).toBe('Colourless Press prints: give the most colours it prints in one pass (a job\'s passes are planned from it)');
    // A machine that does not print needs none; a press given its colours is saved and shows them back
    expect((await as(admin).post('/machine', { machineName: 'Plain Cutter', machineType: 'Cutting', operationKinds: ['sheeting'] })).status).toBe(201);
    const made = (await as(admin).post('/machine', { machineName: 'Colour Press', machineType: 'Offset press', operationKinds: ['printing'], maxColours: 5 })).body.data;
    expect(made.maxColours).toBe(5);
    // The tenant may turn the paper rule off
    await inAdmin((ctx) => app.get(SettingsService).set(ctx, 'masters.paper_needs_size', false));
    const old = await as(admin).post('/paper', { paperType: 'Board Type', quality: 'Sizeless Board', gsm: 300, mill: 'ITC', hsnCode: '4810', status: '1' });
    expect(old.status).toBe(201);
    await inAdmin((ctx) => app.get(SettingsService).set(ctx, 'masters.paper_needs_size', true));
    // An old press saved before the rule
    await inAdmin((ctx) => ctx.tx.update(machines).set({ maxColours: null }).where(eq(machines.name, 'Colour Press')));
    const checked = (await as(admin).get('/master-data-check')).body.data as { key: string; count: number; rows: { _id: string; name: string }[] }[];
    expect(checked.map((g) => g.key)).toEqual(['paper_size', 'paper_type', 'press_colours', 'coating_item', 'film_item', 'product_size', 'pantone_twins']);
    expect(checked.find((g) => g.key === 'paper_size')?.rows.map((r) => r._id)).toContain(old.body.data._id);
    // Never used: told apart, and made inactive with a click (owner 2026-12-13), with its reason on its history
    const sizes = checked.find((g) => g.key === 'paper_size') as unknown as { unused: number; retire: string; rows: { _id: string; inUse: boolean }[] };
    expect([sizes.retire, sizes.rows.find((r) => r._id === old.body.data._id)?.inUse]).toEqual(['item_update', false]);
    const retired = await as(admin).post('/master-data-check/paper_size/retire', { ids: [old.body.data._id] });
    expect([retired.status, retired.body.message, retired.body.data]).toEqual([200, '1 made inactive', { retired: 1, left: 0 }]);
    expect((await as(admin).get(`/paper/${old.body.data._id}`)).body.data.status).toBe(0);
    expect(((await as(admin).get('/master-data-check')).body.data as typeof checked).find((g) => g.key === 'paper_size')?.rows.map((r) => r._id)).not.toContain(old.body.data._id);
    // A press is given its colours, never made inactive from here; who may not change paper may not either
    expect((await as(admin).post('/master-data-check/press_colours/retire', { ids: ['x'] })).body.message).toBe('These records are fixed on their own form, not made inactive from here');
    expect((await as(await userWith('Paper Reader', ['product_update'])).post('/master-data-check/paper_size/retire', { ids: [old.body.data._id] })).status).toBe(403);
    expect(checked.find((g) => g.key === 'press_colours')?.rows.map((r) => r.name)).toEqual(['Colour Press']);
    // The same Pantone kept twice however written: both listed, a third ink of another Pantone not
    for (const materialName of ['Pantone 485C', 'P 485 C', 'PMS 300 C']) await as(admin).post('/ink-and-chemical', { materialName, unitSymbol: 'Kg', hsnCode: '3215', status: '1' });
    const twins = ((await as(admin).get('/master-data-check')).body.data as typeof checked).find((g) => g.key === 'pantone_twins');
    expect(twins?.rows.map((r) => r.name)).toEqual(['P 485 C', 'Pantone 485C']);
    // Only who reads paper or machines sees it
    expect((await as(await userWith('No Masters', ['materialRequisition_read'])).get('/master-data-check')).status).toBe(403);
  });
});

describe('one Supplier screen (owner 2026-12-13: Supplier, Vendor and Job Workers merged)', () => {
  test('what a supplier supplies is ticked on its form; the list shows a kind or all; a job worker with its processes; at least one kind', async () => {
    const made = (await as(admin).post('/supplier', { supplierName: 'Shree Dies And Lamination', roles: ['tooling', 'job_work'], gstRegistrationType: 'unregistered', status: 1 })).body.data;
    expect(made.roles).toEqual(['tooling', 'job_work']);
    const names = async (role?: string) => (await as(admin).get(`/supplier?status=1&limit=1000${role ? `&role=${role}` : ''}`)).body.data.data.map((r: { supplierName: string }) => r.supplierName);
    // No role asked: the material suppliers, as the pickers always had
    expect(await names()).not.toContain('Shree Dies And Lamination');
    expect(await names('material')).not.toContain('Shree Dies And Lamination');
    expect(await names('tooling')).toContain('Shree Dies And Lamination');
    expect(await names('all')).toEqual(expect.arrayContaining(['Shree Dies And Lamination', 'Undo Traders']));
    const worker = (await as(admin).get('/supplier?status=1&limit=1000&role=job_work')).body.data.data.find((r: { _id: string }) => r._id === made._id);
    expect(worker).toMatchObject({ processes: [] });
    expect(worker.openOrders).toBeUndefined();
    // The same one in the Vendor and Job Workers routes the other screens read
    expect((await as(admin).get('/vendor/dropdown')).body.data.map((v: { _id: string }) => v._id)).toContain(made._id);
    expect((await as(admin).get('/job-worker')).body.data.data.map((v: { _id: string }) => v._id)).toContain(made._id);
    // Ticks changed: material added, job work taken off (no open orders); none ticked is refused
    expect((await as(admin).put(`/supplier/${made._id}`, { roles: ['material', 'tooling'] })).body.data.roles).toEqual(['material', 'tooling']);
    const none = await as(admin).put(`/supplier/${made._id}`, { roles: [] });
    expect([none.status, none.body.message]).toEqual([400, 'A supplier needs at least one role: material, tooling, job_work']);
  });
});

// WhatsApp's group ids end with an at sign and "g.us": built from parts so no source text looks like an email address (owner-emails-only)
const WA_GROUP = `120363000000000077${'@g'}.us`;

describe('the WhatsApp group of a supplier and of a vendor (last: it makes suppliers, the codes above count on theirs)', () => {
  test('a vendor keeps its group and agreement; a bad id is refused; the agreement needs a number or a group', async () => {
    const bad = await as(admin).post('/vendor', { vendorName: 'Group Plates', whatsappGroupId: 'my group' });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toMatch(/Not a WhatsApp group id/);
    const res = await as(admin).post('/vendor', { vendorName: 'Group Plates', whatsappGroupId: WA_GROUP, whatsappConsent: { given: true } });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ whatsappGroupId: WA_GROUP, whatsappConsent: { given: true } });
    const vendor = res.body.data._id;
    expect((await as(admin).get(`/vendor/${vendor}`)).body.data).toMatchObject({ whatsappGroupId: WA_GROUP, whatsappConsent: { given: true } });
    // Cleared: the group goes, and the agreement can no longer be given again with nothing to send to
    const cleared = await as(admin).put(`/vendor/${vendor}`, { whatsappGroupId: '' });
    expect(cleared.body.data.whatsappGroupId).toBeNull();
    const again = await as(admin).post('/vendor', { vendorName: 'No Group Plates', whatsappConsent: { given: true } });
    expect(again.status).toBe(400);
    expect(again.body.message).toMatch(/WhatsApp number or group first/);
  });

  test('a supplier shows the group in its record, its list and its edit', async () => {
    const res = await as(admin).post('/supplier', { supplierName: 'Group Paper', itemTypes: ['paper'], gstRegistrationType: 'unregistered', whatsappGroupId: WA_GROUP });
    expect(res.status).toBe(201);
    expect(res.body.data.whatsappGroupId).toBe(WA_GROUP);
    const id = res.body.data._id;
    expect((await as(admin).get(`/supplier/${id}`)).body.data.whatsappGroupId).toBe(WA_GROUP);
    const edit = await as(admin).put(`/supplier/${id}`, { whatsappGroupId: null });
    expect(edit.body.data.whatsappGroupId).toBeNull();
  });

  test('connecting WhatsApp needs the right to change settings; the group list also serves who edits suppliers; nobody else gets anything', async () => {
    const buyer = await userWith('Wanda Buyer', ['supplier_read', 'supplier_update', 'purchaseOrder_read', 'purchaseOrder_update', 'materialRequisition_approve']);
    for (const [method, path] of [['get', '/whatsapp-web/status'], ['post', '/whatsapp-web/connect'], ['post', '/whatsapp-web/disconnect']] as const) {
      const res = await as(buyer)[method](path);
      expect([path, res.status]).toEqual([path, 403]);
    }
    // A supplier editor may read the groups for the form (409 here: not connected), not run the connection
    expect((await as(buyer).get('/whatsapp-web/groups')).status).toBe(409);
    // Someone who neither changes settings nor edits suppliers: refused on every one
    const reader = await userWith('Rhea Reader', ['supplier_read', 'purchaseOrder_read']);
    for (const [method, path] of [['get', '/whatsapp-web/status'], ['post', '/whatsapp-web/connect'], ['post', '/whatsapp-web/disconnect'], ['get', '/whatsapp-web/groups']] as const) {
      expect([path, (await as(reader)[method](path)).status]).toEqual([path, 403]);
    }
    // No login at all: refused too, and nothing of the status (no QR, no account) in the answer
    const anon = await http().get('/compat/admin/whatsapp-web/status');
    expect(anon.status).toBe(401);
    expect(JSON.stringify(anon.body)).not.toMatch(/qr|account/i);
    const admin2 = await userWith('Sam Settings', ['settings_manage']);
    const ok = await as(admin2).get('/whatsapp-web/status');
    expect(ok.status).toBe(200);
    expect(ok.body.data).toMatchObject({ state: 'off', enabled: false, qr: null, account: null });
    // The screens decide the icon by the old name of the right: the user with it holds it, the buyer does not
    const rightsOf = async (token: string) => JSON.stringify((await as(token).get('/auth/currentUser')).body);
    expect(await rightsOf(admin2)).toContain('inventorySettings_update');
    expect(await rightsOf(buyer)).not.toContain('inventorySettings_update');
    // Not connected: the groups are refused with a plain reason, not a list
    expect((await as(admin2).get('/whatsapp-web/groups')).status).toBe(409);
  });
});
