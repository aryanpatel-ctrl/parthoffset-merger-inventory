/**
 * Files of documents (the current app's attachments on MR, RFQ and PO) and the company's logo, on the local disk store
 * in a throwaway folder (never Cloudinary): who may list, add, download and remove them (the document's own rights
 * for its company and plant), the file types and size, at most 20 per document, none changed once it is cancelled; a
 * removed file keeps its record and leaves the store; the logo on the letterhead of emails (attached as cid:logo) and
 * PDFs; another company sees none of it.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { EventDispatcher } from '../src/core/events/event-dispatcher';
import { AccessService } from '../src/core/authz/access.service';
import { SettingsService } from '../src/core/settings/settings.service';
import { DbService } from '../src/db/db.service';
import { InMemoryMailTransport, MAIL_TRANSPORT } from '../src/integration/mail/mail-transport';
import { SchedulerService } from '../src/integration/scheduler/scheduler.service';
import { PoService } from '../src/modules/purchasing/po.service';
import { RfqService } from '../src/modules/purchasing/rfq.service';
import { MrService, PRQ } from '../src/modules/stock/mr.service';
import { buyingSetup, registerTestJob } from './fixtures/purchasing';
import { startApp } from './helpers';

const DIR = mkdtempSync(path.join(tmpdir(), 'platform-files-'));
/** A 1 x 1 PNG */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const PDF = Buffer.from('%PDF-1.4\n% a drawing\n');

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme', FILE_STORAGE: 'disk', FILE_STORAGE_DIR: DIR, FILE_MAX_MB: '1', MAIL_TRANSPORT: 'memory', PUBLIC_APP_URL: 'https://erp.example.test' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
});
afterAll(async () => { await app.close(); await owner.end(); rmSync(DIR, { recursive: true, force: true }); });
beforeEach(async () => { s = await buyingSetup(app, owner, http); });

const as = (name: string) => ({ Authorization: `Bearer ${s.t.users[name].token}` });
const upload = (docId: string, name: string, content: Buffer, by = 'nita', contentType = 'text/plain') => http().post(`/admin/documents/${docId}/files`).set(as(by)).attach('file', content, { filename: name, contentType });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const binary = (r: any, cb: (err: Error | null, body: Buffer) => void) => { const chunks: Buffer[] = []; r.on('data', (c: Buffer) => chunks.push(c)); r.on('end', () => cb(null, Buffer.concat(chunks))); };
const filesOnDisk = (): string[] => {
  const out: string[] = [];
  const walk = (dir: string) => { for (const e of readdirSync(dir, { withFileTypes: true })) (e.isDirectory() ? walk(path.join(dir, e.name)) : out.push(path.join(dir, e.name))); };
  if (existsSync(DIR)) walk(DIR);
  return out;
};

describe('files of documents', () => {
  test('added, listed and downloaded by the RFQ\'s own rights; the type from the extension, never the browser\'s word; removed: its record kept, out of the store', async () => {
    const { rfq } = await s.sentRfq();
    const before = filesOnDisk().length;
    const res = await upload(rfq.id, 'Die line.pdf', PDF);
    expect([res.status, res.body.message]).toEqual([201, 'File attached']);
    expect(res.body.data).toMatchObject({ fileName: 'Die line.pdf', mimeType: 'application/pdf', sizeBytes: PDF.length, sha256: createHash('sha256').update(PDF).digest('hex'), uploadedBy: s.t.users.nita.id });
    expect(res.body.data.storageKey).toBeUndefined();
    expect(filesOnDisk()).toHaveLength(before + 1);
    const list = await http().get(`/admin/documents/${rfq.id}/files`).set(as('nita'));
    expect(list.body.data.map((f: { fileName: string; uploadedByName: string }) => [f.fileName, f.uploadedByName])).toEqual([['Die line.pdf', 'nita']]);
    const got = await http().get(`/admin/files/${res.body.data.id}`).set(as('nita')).buffer(true).parse(binary);
    expect([got.status, got.headers['content-type'], got.headers['content-disposition'], got.headers['x-content-type-options']]).toEqual([200, 'application/pdf', 'attachment; filename="Die line.pdf"; filename*=UTF-8\'\'Die%20line.pdf', 'nosniff']);
    expect((got.body as Buffer).equals(PDF)).toBe(true);

    // Others: no right on RFQs
    expect((await http().get(`/admin/documents/${rfq.id}/files`).set(as('sunil'))).status).toBe(403);
    expect((await upload(rfq.id, 'x.pdf', PDF, 'sunil')).status).toBe(403);
    expect((await http().get(`/admin/files/${res.body.data.id}`).set(as('sunil'))).status).toBe(403);
    expect((await http().delete(`/admin/files/${res.body.data.id}`).set(as('sunil'))).status).toBe(403);

    const removed = await http().delete(`/admin/files/${res.body.data.id}`).set(as('nita'));
    expect([removed.status, removed.body.message]).toEqual([200, 'File removed']);
    expect(filesOnDisk()).toHaveLength(before);
    expect((await http().get(`/admin/documents/${rfq.id}/files`).set(as('nita'))).body.data).toEqual([]);
    expect((await http().get(`/admin/files/${res.body.data.id}`).set(as('nita'))).status).toBe(404);
    expect((await owner.query(`select deleted_by from stored_files where id = $1`, [res.body.data.id])).rows).toEqual([{ deleted_by: s.t.users.nita.id }]);
  });

  test('the current app\'s rules: its file types, the size limit, a file needed, at most 20, only MR / RFQ / PO, none once cancelled', async () => {
    const { rfq } = await s.sentRfq();
    expect((await upload(rfq.id, 'setup.exe', PDF)).body).toEqual({ status: false, message: '"setup.exe" cannot be attached: use PDF, a JPG / PNG / WEBP / GIF / TIFF image (not SVG or HEIC: save it as PNG or JPG), Word / Excel, CSV, text, CorelDRAW / Illustrator / Photoshop / EPS, or ZIP' });
    expect((await upload(rfq.id, 'big.pdf', Buffer.alloc(1024 * 1024 + 1, 1))).body).toEqual({ status: false, message: '"big.pdf" is larger than 1 MB' });
    // A bigger file is stopped while it is read (the app's upload limit is FILE_MAX_MB), never held in memory whole
    const huge = await upload(rfq.id, 'huge.pdf', Buffer.alloc(3 * 1024 * 1024, 1));
    expect([huge.status, huge.body.message]).toEqual([413, 'File too large']);
    expect((await http().post(`/admin/documents/${rfq.id}/files`).set(as('nita')).send({})).body).toEqual({ status: false, message: 'Choose a file to attach' });
    for (let i = 0; i < 20; i += 1) expect((await upload(rfq.id, `sheet-${i}.csv`, Buffer.from(`a,b\n${i},1\n`))).status).toBe(201);
    expect((await upload(rfq.id, 'one-more.txt', Buffer.from('x'))).body).toEqual({ status: false, message: 'At most 20 files per document. Remove one first.' });
    const [first] = (await http().get(`/admin/documents/${rfq.id}/files`).set(as('nita'))).body.data;
    expect(first.mimeType).toBe('text/csv');

    const { po } = await s.sentPo('local');
    expect((await upload(po.id, 'challan.jpg', PNG, 'nita', 'image/jpeg')).status).toBe(201);
    const [{ id: grnTypeDoc }] = (await owner.query(`select id from documents where doc_type = 'QR' limit 1`)).rows;
    expect((await upload(grnTypeDoc, 'x.pdf', PDF)).body).toEqual({ status: false, message: 'Files are kept only for MR, PRQ, JMD, RFQ, PO, GRN, JS, AW, CPO, DSP' });
    // A Purchase Requisition opens on the MR page and keeps files with the MR's rights: its maker adds one
    const prq = await s.inT((ctx) => app.get(MrService).create(ctx, { mrType: 'advance', purposeCategory: 'other', purpose: 'Season build', plantId: s.t.ahd, lines: [{ itemId: s.t.ink, quantity: 5 }] }, undefined, { docType: PRQ }), 'ravi');
    expect((await upload(prq.id, 'quote.pdf', PDF, 'ravi', 'application/pdf')).status).toBe(201);
    expect((await http().get(`/admin/documents/${prq.id}/files`).set(as('ravi'))).body.data.map((f: { fileName: string }) => f.fileName)).toEqual(['quote.pdf']);

    await s.inT((ctx) => app.get(RfqService).cancel(ctx, rfq.id, 'The job was cancelled'), 'nita');
    expect((await upload(rfq.id, 'late.pdf', PDF)).body.message).toBe(`${rfq.number} is cancelled: files cannot be attached any more`);
    expect((await http().delete(`/admin/files/${first.id}`).set(as('nita'))).body.message).toBe(`${rfq.number} is cancelled: its files stay as they are`);
  });

  test('an MR: its readers see the files (the approver too), only its writers add them', async () => {
    const mr = await s.approvedMr();
    expect((await upload(mr.id, 'spec.pdf', PDF, 'ravi')).status).toBe(201);
    expect((await http().get(`/admin/documents/${mr.id}/files`).set(as('meena'))).body.data).toHaveLength(1);
    expect((await upload(mr.id, 'spec2.pdf', PDF, 'meena')).body.message).toMatch(/^You do not have the right to change the files of MR-/);
  });
});

describe('the company\'s logo', () => {
  test('a PNG or JPEG kept for the company (settings_manage); on the letterhead of emails (attached as cid:logo) and of the PO\'s PDF', async () => {
    expect((await http().post(`/admin/org/companies/${s.t.companyId}/files`).set(as('nita')).attach('file', PNG, 'logo.png')).status).toBe(403);
    // The company's settings right for the whole company (a plant's grant is not enough for the company's own files)
    const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, 'Settings', '{settings_manage}') returning id`, [s.t.tenantId])).rows;
    await s.inT((ctx) => app.get(AccessService).assignRole(ctx, { userId: s.t.users.nita.id, roleId, companyId: s.t.companyId }));
    expect((await http().post(`/admin/org/companies/${s.t.companyId}/files`).set(as('nita')).attach('file', PDF, 'logo.pdf')).body.message).toBe('"logo.pdf" can\'t be the logo: use a PNG or JPEG image');
    const logo = await http().post(`/admin/org/companies/${s.t.companyId}/files`).set(as('nita')).attach('file', PNG, 'logo.png');
    expect([logo.status, logo.body.data.ownerType, logo.body.data.mimeType]).toEqual([201, 'company', 'image/png']);
    await s.inT((ctx) => app.get(SettingsService).set(ctx, 'company.letterhead', { address: '5 Ring Road, Ahmedabad 380015', logoFileId: logo.body.data.id }, { companyId: s.t.companyId }));
    await owner.query(`update suppliers set email = 'patelaryan2707+shree@gmail.com' where id = $1`, [s.t.mumbai]);

    const mail = app.get<InMemoryMailTransport>(MAIL_TRANSPORT);
    mail.clear();
    const { po: draft } = await s.sentPo('mumbai', { send: false });
    const sent = await s.inT(async (ctx) => app.get(PoService).send(ctx, draft.id, 'email', await s.who('nita')), 'nita');
    await app.get(EventDispatcher).drain();
    const order = mail.sent.find((m) => m.subject.startsWith('Purchase Order')) as (typeof mail.sent)[number];
    expect(order.html).toContain('src="cid:logo"');
    expect(order.attachments.map((a) => [a.filename, a.cid ?? null])).toEqual([[`${sent.number}.pdf`, null], ['logo.png', 'logo']]);
    expect(order.attachments[1].content.equals(PNG)).toBe(true);
    // The PDF draws the logo (an image on its first page) instead of the company's name in blue
    const pdf = await http().get(`/admin/purchase-orders/${draft.id}/pdf`).set(as('nita')).buffer(true).parse(binary);
    expect((pdf.body as Buffer).toString('latin1')).toMatch(/\/Subtype \/Image/);
  });

  test('another company sees none of the files', async () => {
    const { rfq } = await s.sentRfq();
    expect((await upload(rfq.id, 'a.pdf', PDF)).status).toBe(201);
    const [{ id: other }] = (await owner.query(`insert into tenants (code, name) values ('bravo', 'Bravo') returning id`)).rows;
    const seen = await app.get(DbService).forTenant(other, (tx) => tx.execute('select count(*)::int as n from stored_files'));
    expect(seen.rows[0].n).toBe(0);
  });
});

describe('files uploaded before their record (S5b: the current screens\' POST /upload)', () => {
  const stage = (name: string, content: Buffer, by = 'sunil') => http().post('/admin/files/staged').set(as(by)).attach('file', content, { filename: name, contentType: 'application/pdf' });

  test('kept for the uploader only; a GRN saved with its id takes it; never someone else\'s; gone after 24 hours unless a record took it', async () => {
    const made = await stage('challan.pdf', PDF);
    expect(made.status).toBe(201);
    expect(made.body.data).toMatchObject({ ownerType: 'staged', fileName: 'challan.pdf', uploadedBy: s.t.users.sunil.id });
    const fileId = made.body.data.id;
    // Only its uploader sees it while it waits
    expect((await http().get(`/admin/files/${fileId}`).set(as('qadir'))).status).toBe(404);
    expect((await http().get(`/admin/files/${fileId}`).set(as('sunil'))).status).toBe(200);
    // A GRN takes it by its id
    const { po } = await s.sentPo('mumbai');
    const grn = await http().post('/admin/grns').set(as('sunil')).send({ poId: po.id, storageLocationId: s.t.store, lines: [{ poLineId: po.lines[0].id, quantity: 6 }] });
    expect((await http().post(`/admin/documents/${grn.body.data.id}/files/staged/${fileId}`).set(as('qadir'))).status).toBe(404);
    const attached = await http().post(`/admin/documents/${grn.body.data.id}/files/staged/${fileId}`).set(as('sunil'));
    expect(attached.status).toBe(201);
    expect(attached.body.data).toMatchObject({ ownerType: 'document', ownerId: grn.body.data.id });
    expect((await http().get(`/admin/documents/${grn.body.data.id}/files`).set(as('qadir'))).body.data.map((f: { fileName: string }) => f.fileName)).toEqual(['challan.pdf']);
    // Another one never attached: removed by the scheduler after its time, its bytes out of the store
    const left = (await stage('photo.pdf', PDF)).body.data.id;
    expect((await app.get(SchedulerService).runDue(new Date(Date.now() + 23 * 3600e3))).stagedFilesRemoved).toBe(0);
    expect((await app.get(SchedulerService).runDue(new Date(Date.now() + 25 * 3600e3))).stagedFilesRemoved).toBe(1);
    expect((await http().get(`/admin/files/${left}`).set(as('sunil'))).status).toBe(404);
    expect((await owner.query('select deleted_at is not null as gone from stored_files where id = $1', [left])).rows[0].gone).toBe(true);
    expect(filesOnDisk().filter((f) => f.includes(s.t.tenantId))).toHaveLength(1);
  });
});
