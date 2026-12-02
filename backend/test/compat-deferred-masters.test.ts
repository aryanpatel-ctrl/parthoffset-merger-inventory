/**
 * Deferred masters fixes over HTTP (2026-11-28): a new category's / paper type's code from the server, with the
 * prefix the screens show (settings masters.category_code_prefix, masters.paper_type_code_prefix; MASTERS-17), and the
 * master code patterns on the Number Series screen (MASTERS-24).
 */
import type { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let admin: string;

const compat = {
  get: (path: string) => http().get(`/compat/admin${path}`).set('Authorization', `Bearer ${admin}`),
  post: (path: string, body: object = {}) => http().post(`/compat/admin${path}`).set('Authorization', `Bearer ${admin}`).send(body),
  put: (path: string, body: object = {}) => http().put(`/compat/admin${path}`).set('Authorization', `Bearer ${admin}`).send(body),
  delete: (path: string) => http().delete(`/compat/admin${path}`).set('Authorization', `Bearer ${admin}`),
};
const setting = (key: string, value: unknown) => http().put(`/admin/settings/${key}`).set('Authorization', `Bearer ${admin}`).send({ value });

beforeAll(async () => {
  ({ app, http } = await startApp());
  admin = (await http().post('/__test/reset')).body.token;
});

afterAll(async () => {
  await app.close();
});

describe('category and paper type codes from the server', () => {
  test('next-code: the code a name gives, with today\'s prefix; none for a name that gives none; the category already using it', async () => {
    expect((await compat.get('/category/next-code?name=Table%20Calendar')).body.data).toEqual({ code: 'PARC-TC', bare: 'TC', abbreviation: 'TC', prefix: 'PARC-', usedBy: null });
    expect((await compat.get('/category/next-code?name=123')).body.data).toMatchObject({ code: '', bare: '' });
    expect((await compat.get('/paper-type/next-code?name=Art%20Paper')).body.data).toEqual({ code: 'PARPT-AP', bare: 'AP', abbreviation: 'AP', prefix: 'PARPT-' });

    const pt = (await compat.post('/paper-type', { name: 'Art Paper' })).body.data;
    expect(pt.code).toBe('PARPT-AP');
    const box = (await compat.post('/category', { name: 'Box', allowedPaperTypes: [pt._id] })).body.data;
    expect(box.code).toBe('PARC-BO');
    expect((await compat.get('/category/next-code?name=Box')).body.data.usedBy).toBe('Box');
  });

  test('a prefix set in the settings shows on the lists and the next code, and is taken off what is sent back', async () => {
    expect((await setting('masters.category_code_prefix', 'CT-')).status).toBe(200);
    expect((await setting('masters.paper_type_code_prefix', '')).status).toBe(200);
    expect((await setting('masters.category_code_prefix', 'A B')).status).toBe(422);
    expect((await compat.get('/category/next-code?name=Leaflet')).body.data.code).toBe('CT-LF');
    const list = (await compat.get('/category')).body.data;
    const box = (list.data ?? list).find((c: { name: string }) => c.name === 'Box');
    expect(box.code).toBe('CT-BO');
    expect(box.allowedPaperTypes[0].code).toBe('AP');
    const all = (await compat.get('/category/all')).body.data;
    expect(all.find((c: { name: string }) => c.name === 'Box').code).toBe('CT-BO');
    // The form sends the code it was shown: the stored code is unchanged
    const again = (await compat.put(`/category/${box._id}`, { name: 'Box', code: 'CT-BO', allowedPaperTypes: [box.allowedPaperTypes[0]._id] })).body.data;
    expect(again.code).toBe('CT-BO');
  });
});

describe('master codes on the Number Series screen', () => {
  test('each kind with its pattern and next code; a pattern tried, saved (checked by its own rules) and back to the default', async () => {
    const rows = (await compat.get('/inventory/number-series/master-codes')).body.data;
    expect(rows.find((r: { kind: string }) => r.kind === 'supplier')).toMatchObject({ label: 'Supplier', pattern: 'SUP{####}', defaultPattern: 'SUP{####}', own: false, next: 'SUP0001' });
    expect(rows.find((r: { kind: string }) => r.kind === 'product')).toMatchObject({ parts: ['CAT'], next: 'PRD00001' });
    // A part stays shown as the part in a preview
    expect((await compat.get('/inventory/number-series/master-codes/product/preview?pattern=P%7B%23%23%23%23%23%7D%7BCAT%7D')).body.data).toEqual({ next: 'P00001{CAT}' });
    expect(rows.map((r: { kind: string }) => r.kind)).toEqual(expect.arrayContaining(['client', 'product', 'supplier', 'machine', 'floorPerson', 'item.paper']));

    expect((await compat.get('/inventory/number-series/master-codes/supplier/preview?pattern=PARS%7B%23%23%23%23%7D')).body.data).toEqual({ next: 'PARS0001' });
    expect((await compat.get('/inventory/number-series/master-codes/supplier/preview?pattern=S-%7BYYYY%7D-%7B%23%7D')).status).toBe(400);
    expect((await compat.get('/inventory/number-series/master-codes/nothing/preview')).status).toBe(404);

    expect((await compat.put('/inventory/number-series/master-codes/client', { pattern: 'PARC{####}{CAT}' })).status).toBe(400);
    const saved = (await compat.put('/inventory/number-series/master-codes/supplier', { pattern: 'PARS{####}' })).body.data;
    expect(saved).toMatchObject({ kind: 'supplier', pattern: 'PARS{####}', own: true, next: 'PARS0001' });
    expect((await compat.get('/supplier/next-code')).body.data.supplierCode).toBe('PARS0001');
    const back = (await compat.delete('/inventory/number-series/master-codes/supplier')).body.data;
    expect(back).toMatchObject({ pattern: 'SUP{####}', own: false });
  });
});
