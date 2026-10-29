/**
 * Files attached to an MR / RFQ / PO (user decision 2026-10-24). On disk when Cloudinary is not set up (tests, local
 * runs); on Cloudinary (here a stand-in for its library) when its three keys are set: private files, downloads go
 * through the ERP. Only accepted types, at most 10 MB; not on a cancelled document; a file listed on two documents
 * (an amendment) is deleted from the storage only when the last one drops it.
 */
const fs = require('fs');
const request = require('supertest');
const db = require('../helpers/db');
const { api, makeUser, server } = require('../helpers/http');
const storage = require('../../core/utils/fileStorage');
const Supplier = require('../../modules/master/models/supplier.model');

// A stand-in for the Cloudinary library (the real one needs an account): it keeps uploads in memory
const mockCloud = { files: new Map(), uploads: [], destroyed: [] };
jest.mock('cloudinary', () => ({
  v2: {
    config: () => {},
    uploader: {
      upload_stream: (options, cb) => {
        const chunks = [];
        const { Writable } = require('stream');
        const w = new Writable({ write(c, e, next) { chunks.push(c); next(); } });
        w.on('finish', () => {
          const publicId = `${options.folder}/${options.public_id}`;
          mockCloud.files.set(publicId, Buffer.concat(chunks));
          mockCloud.uploads.push({ publicId, options });
          cb(null, { public_id: publicId });
        });
        return w;
      },
      destroy: async (publicId, options) => { mockCloud.destroyed.push({ publicId, options }); mockCloud.files.delete(publicId); return { result: 'ok' }; },
    },
    utils: { private_download_url: (publicId, format, options) => `https://api.cloudinary.test/download?public_id=${encodeURIComponent(publicId)}&type=${options.type}&rt=${options.resource_type}` },
  },
}));

beforeAll(db.connect);
afterAll(db.disconnect);

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
let who; let A; let supplier;
beforeAll(async () => {
  who = await makeUser({ name: 'Files buyer', superAdmin: true });
  A = api(who);
  supplier = await Supplier.create({ supplierName: 'Files Supplier', gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1 });
});

const attach = (docType, id, name, content) => request(server).post(`/admin/inventory/attachments/${docType}/${id}`)
  .set('Authorization', `Bearer ${who.token}`).attach('file', Buffer.isBuffer(content) ? content : Buffer.from(content), name);
const download = (docType, id, attId) => request(server).get(`/admin/inventory/attachments/${docType}/${id}/${attId}/download`)
  .set('Authorization', `Bearer ${who.token}`).buffer(true).parse((res, cb) => { const d = []; res.on('data', (c) => d.push(c)); res.on('end', () => cb(null, Buffer.concat(d))); });
const newPo = () => A.ok.post('/inventory/purchase-order', { supplier: String(supplier._id), expectedDeliveryDate: day(7), items: [{ itemType: 'other', itemName: 'Files board', quantity: 5, unit: 'Kg', rate: 10 }] });

test('on disk: attach, list, download, remove; wrong type / too big / cancelled refused', async () => {
  expect(storage.isCloud()).toBe(false);
  const po = await newPo();
  const up = await attach('po', po._id, 'Artwork spec.pdf', '%PDF-1.4 spec');
  expect(up.status).toBe(200);
  const [file] = up.body.data;
  expect(file).toMatchObject({ fileName: 'Artwork spec.pdf', provider: 'disk', size: 13 });
  expect((await A.ok.get(`/inventory/attachments/po/${po._id}`)).map((f) => f.fileName)).toEqual(['Artwork spec.pdf']);
  const got = await download('po', po._id, file._id);
  expect(got.status).toBe(200);
  expect(got.headers['content-disposition']).toMatch(/Artwork spec\.pdf/);
  expect(got.body.toString()).toBe('%PDF-1.4 spec');
  // The PO itself lists it
  expect((await A.ok.get(`/inventory/purchase-order/${po._id}`)).attachments.map((f) => f.fileName)).toEqual(['Artwork spec.pdf']);
  const saved = (await A.ok.get(`/inventory/purchase-order/${po._id}`)).attachments[0];
  const onDisk = storage.diskPath(saved.key);
  expect(fs.existsSync(onDisk)).toBe(true);

  expect((await attach('po', po._id, 'virus.exe', 'MZ')).status).toBe(400);
  expect((await attach('po', po._id, 'big.pdf', Buffer.alloc(11 * 1024 * 1024))).status).toBe(400);

  const removed = await A.delete(`/inventory/attachments/po/${po._id}/${file._id}`);
  expect(removed.status).toBe(200);
  expect(removed.body.data).toEqual([]);
  expect(fs.existsSync(onDisk)).toBe(false);

  // MR and RFQ take files too; a cancelled document does not
  const mr = await A.ok.post('/inventory/material-requisition', { origin: 'advance_purchase', purpose: { category: 'safety_stock', text: 'files' }, requestingDepartment: 'production', requiredDate: day(10), items: [{ itemType: 'other', itemName: 'Files glue', quantity: 5, unit: 'Nos' }] });
  expect((await attach('mr', mr._id, 'drawing.cdr', 'cdr')).status).toBe(200);
  await A.ok.post(`/inventory/material-requisition/${mr._id}/cancel`, { reason: 'not needed now' });
  const late = await attach('mr', mr._id, 'late.pdf', '%PDF');
  expect(late.status).toBe(400);
  expect(late.body.message).toMatch(/cancelled/);
});

test('on Cloudinary: private raw upload, download through the ERP, delete; a file still listed elsewhere is kept', async () => {
  process.env.CLOUDINARY_CLOUD_NAME = 'demo'; process.env.CLOUDINARY_API_KEY = 'k'; process.env.CLOUDINARY_API_SECRET = 's';
  const realFetch = global.fetch;
  global.fetch = async (url) => {
    const id = decodeURIComponent(new URL(url).searchParams.get('public_id'));
    const body = mockCloud.files.get(id);
    return body ? { ok: true, status: 200, headers: new Map([['content-type', 'application/pdf']]), arrayBuffer: async () => body } : { ok: false, status: 404, headers: new Map() };
  };
  try {
    expect(storage.isCloud()).toBe(true);
    const po = await newPo();
    const up = await attach('po', po._id, 'Quote.pdf', '%PDF-cloud');
    expect(up.status).toBe(200);
    expect(up.body.data[0]).toMatchObject({ provider: 'cloudinary', fileName: 'Quote.pdf' });
    expect(mockCloud.uploads.at(-1).options).toMatchObject({ resource_type: 'raw', type: 'authenticated' });
    const saved = (await A.ok.get(`/inventory/purchase-order/${po._id}`)).attachments[0];
    const got = await download('po', po._id, saved._id);
    expect(got.status).toBe(200);
    expect(got.body.toString()).toBe('%PDF-cloud');

    // The same file listed on a second PO (as an amendment copies it): removing it from one keeps it in the cloud
    const po2 = await newPo();
    await require('mongoose').model('PurchaseOrder').updateOne({ _id: po2._id }, { $push: { attachments: saved } });
    await A.ok.delete(`/inventory/attachments/po/${po._id}/${saved._id}`);
    expect(mockCloud.destroyed).toEqual([]);
    expect((await download('po', po2._id, saved._id)).status).toBe(200);
    await A.ok.delete(`/inventory/attachments/po/${po2._id}/${saved._id}`);
    expect(mockCloud.destroyed.map((d) => [d.publicId, d.options.type, d.options.resource_type])).toEqual([[saved.key, 'authenticated', 'raw']]);
  } finally {
    global.fetch = realFetch;
    delete process.env.CLOUDINARY_CLOUD_NAME; delete process.env.CLOUDINARY_API_KEY; delete process.env.CLOUDINARY_API_SECRET;
  }
});
