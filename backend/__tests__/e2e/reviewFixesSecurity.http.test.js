/**
 * Review findings 2026-10-29 (security and supplier messages), one test (or group) per finding:
 *  1. a list filter / sort on a secret (password hash, tokens) is ignored: no yes / no oracle on the hash
 *  2. a PO cancelled / put on hold, or an RFQ cancelled, while its queued message waits never sends it
 *  3. a supplier quotation with an unreadable form field does not leave its files on the disk
 *  4. the PO cancellation is retried only for a temporary failure, and its WhatsApp message goes once
 *  5. MR / RFQ / PO files kept on the server disk are not served by the public /uploads route
 *  6. the MR create right adds / removes files only on one's own MR
 *  7. /admin/upload: no folder outside uploads/, no web page / script / SVG; /uploads never runs an uploaded page
 *  8. only a Super Admin gives the Super Admin role; nobody gives rights he does not hold
 *  9. "Route not found" never carries a supplier link token or ?token=
 * 10. localhost origins are refused by CORS in production
 */
process.env.SMTP_HOST = 'smtp.test.local';
process.env.SMTP_USER = 'erp@test.local';
process.env.SMTP_PASS = 'x';
process.env.MAIL_FROM_EMAIL = 'erp@test.local';
process.env.PUBLIC_APP_URL = process.env.PUBLIC_APP_URL || 'https://erp.test.local';
process.env.WHATSAPP_PHONE_NUMBER_ID = process.env.WHATSAPP_PHONE_NUMBER_ID || 'test-number-id';
process.env.WHATSAPP_ACCESS_TOKEN = process.env.WHATSAPP_ACCESS_TOKEN || 'test-token';

const flaky = new Set(); // addresses whose mail server times out (temporary)
const broken = new Set(); // addresses refused for good (permanent)
let duringSend = null; // runs once while the next mail is "on its way"
const mockSend = jest.fn(async (mail) => {
  if (duringSend) {
    const fn = duringSend;
    duringSend = null;
    await fn(mail);
  }
  if (flaky.has(mail.to)) throw new Error('Connection timeout (ETIMEDOUT)');
  if (broken.has(mail.to)) throw new Error('550 5.1.1 Mailbox unavailable');
  return { messageId: `m-${mockSend.mock.calls.length}` };
});
jest.mock('nodemailer', () => ({ createTransport: () => ({ sendMail: mockSend, verify: async () => true }) }));

const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const request = require('supertest');
const K = require('../break/rfq/_kit');
const { api, server } = require('../helpers/http');
const outbox = require('../../core/utils/outbox');
const OutboxEvent = require('../../core/models/outboxEvent.model');
const { User, Role } = require('../../core/models');
const whatsapp = require('../../core/utils/whatsapp');
const storage = require('../../core/utils/fileStorage');
const communication = require('../../modules/inventory/services/poCommunication.service');
const vendorLinks = require('../../modules/inventory/services/vendorLink.service');
const vendorPortal = require('../../modules/inventory/services/vendorPortal.service');
const PoSupplierLink = require('../../modules/inventory/models/poSupplierLink.model');
const logger = require('../../utils/logger');

require('../../modules/inventory/services/outboxHandlers');

const { idOf, day } = K;
const { PurchaseOrder, VendorRFQ } = K.models;
const WhatsAppMessage = () => mongoose.model('WhatsAppMessage');
const UPLOADS = storage.UPLOADS;
const TEST_FOLDER = `reviewfix-${Date.now()}`;
const cleanup = [];
const emptyDirs = []; // removed only when still empty

let waSeq = 0;
beforeAll(async () => {
  await K.connect();
  // Meta stand-in: every WhatsApp template "goes out" (each with its own message id)
  jest.spyOn(whatsapp, 'sendTemplate').mockImplementation(async () => { waSeq += 1; return { success: true, messageId: `wamid-${waSeq}` }; });
});
afterAll(async () => {
  cleanup.forEach((p) => fs.rmSync(p, { recursive: true, force: true }));
  emptyDirs.forEach((p) => { try { fs.rmdirSync(p); } catch (e) { /* not empty or gone */ } });
  fs.rmSync(path.join(UPLOADS, TEST_FOLDER), { recursive: true, force: true });
  await K.disconnect();
});
beforeEach(async () => {
  await K.fresh({ review: false });
  await K.Supplier.updateMany({}, [{ $set: { email: { $concat: [{ $toLower: { $substrCP: ['$supplierName', 11, 5] } }, '@mill.test'] } } }]);
  mockSend.mockClear();
  flaky.clear();
  broken.clear();
  duringSend = null;
});

const emailOf = async (s) => (await K.Supplier.findById(s._id).lean()).email;
const poOf = (po) => PurchaseOrder.findById(po._id).lean();
const mailsTo = (to, pattern) => mockSend.mock.calls.filter(([m]) => m.to === to && pattern.test(m.subject)).length;
const ORDER = /^(Reminder: )?(Revised )?Purchase Order/; // the PO itself (not its cancellation / hold notices)
const MR = () => mongoose.model('MaterialRequisition');
const makeDue = (filter) => OutboxEvent.updateMany(filter, { $set: { runAfter: new Date(Date.now() - 1000) } });
const sentPo = async (supplier = K.s1, sendVia = 'email') => {
  const po = await K.SUPER.ok.post('/inventory/purchase-order', {
    supplier: idOf(supplier), expectedDeliveryDate: day(9), modeOfTransport: 'road',
    items: [{ itemType: 'other', itemName: K.name('Glue'), quantity: 5, unit: 'Nos', rate: 20, gstPercent: 0 }],
  });
  await K.SUPER.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  const res = await K.SUPER.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia });
  expect(res.status).toBe(200);
  return po;
};

/** A user with this role and a signed token (helpers/http makeUser makes its own role) */
let userSeq = 0;
const userWith = async (role, name = 'Person') => {
  userSeq += 1;
  const u = await User.create({ name: `${name} ${userSeq}`, email: `rf${userSeq}${Date.now()}@test.local`, userName: `rf${userSeq}${Date.now()}`, password: 'x', roles: [role._id], status: 1, tokenVersion: 1, isFirstLogin: false });
  const token = jwt.sign({ id: String(u._id), tokenVersion: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });
  return { _id: u._id, id: String(u._id), token, api: api({ token }) };
};
const mkRole = (roleName, permissions = []) => Role.create({ roleId: 500000 + Math.floor(Math.random() * 1e6), roleName: `${roleName} ${Date.now()}${Math.floor(Math.random() * 1e4)}`, permissions, status: 1 });

// ================================================================== 1
test('1. a list filter or sort on the password hash / tokens is ignored (no yes / no answer about the hash); other filters work', async () => {
  const reader = await userWith(await mkRole('Reader', ['user_read']));
  const target = await userWith(await mkRole('Clerk'), 'Target');
  await User.collection.updateOne({ _id: target._id }, { $set: { password: '$2b$10$Mabcdefghijklmnopqrstuv', resetToken: 'reset-abc', refreshToken: 'refresh-abc', tokenVersion: 7 } });
  const total = async (filter, extra = {}) => {
    const res = await reader.api.get('/user', { filter: JSON.stringify(filter), ...extra });
    expect(res.status).toBe(200);
    return res.body.data.pagination.total;
  };
  const one = { _id: target.id };
  // The same answer whether the guess about the hash is right or wrong: the condition is dropped
  expect(await total({ ...one, password: { $gte: '$2b$10$M' } })).toBe(1);
  expect(await total({ ...one, password: { $gte: '$2b$10$N' } })).toBe(1);
  expect(await total({ ...one, password: { $regex: '^\\$2b\\$10\\$Z' } })).toBe(1);
  expect(await total({ $and: [one, { password: { $lt: '$2a' } }] })).toBe(1);
  expect(await total({ ...one, resetToken: 'wrong' })).toBe(1);
  expect(await total({ ...one, refreshToken: { $exists: false } })).toBe(1);
  expect(await total({ ...one, tokenVersion: { $gt: 100 } })).toBe(1);
  // The user list still filters on its own fields
  expect(await total({ ...one, name: 'Somebody else' })).toBe(0);
  expect(await total({ ...one, status: 1, email: (await User.findById(target._id).lean()).email })).toBe(1);

  // Sort: by the hash would order the rows by it; it is ignored (newest first, the default)
  const older = await userWith(await mkRole('Clerk'), 'Older');
  await User.collection.updateOne({ _id: older._id }, { $set: { password: 'zzzz', updatedAt: new Date(Date.now() - 864e5), createdAt: new Date(Date.now() - 864e5) } });
  await User.collection.updateOne({ _id: target._id }, { $set: { password: 'aaaa' } });
  const ids = [older.id, target.id];
  const sorted = await reader.api.get('/user', { filter: JSON.stringify({ _id: { $in: ids } }), sort: JSON.stringify({ password: -1 }) });
  expect(sorted.body.data.data.map((u) => String(u._id))).toEqual([target.id, older.id]);
  expect(JSON.stringify(sorted.body)).not.toMatch(/"password"|zzzz|aaaa/);
});

// ================================================================== 2 + 4 (PO)
test('2. PO cancelled while its email waits for a retry: no cancellation is due, the retry never sends the PO or makes a new supplier link', async () => {
  const to = await emailOf(K.s1);
  flaky.add(to);
  const po = await sentPo();
  const send = await OutboxEvent.findOne({ type: 'po.sendOrder', 'payload.poId': idOf(po) }).lean();
  expect(send).toMatchObject({ status: 'pending', attempts: 1 });
  expect((await poOf(po)).emailStatus).toBe('sending');

  await K.SUPER.ok.post(`/inventory/purchase-order/${po._id}/cancel`, { reason: 'Client cancelled the job' });
  await outbox.processPending(); // the cancellation (the PO email's retry is not due yet)
  let now = await poOf(po);
  expect(now.emailStatus).toBe('not_sent');
  expect(now.emailError).toMatch(/cancelled before it went out/);
  expect(now.communicationLog.some((l) => l.detail === 'PO email not sent: the PO was cancelled before it went out')).toBe(true);
  expect(mailsTo(to, /^Cancelled/)).toBe(0); // nothing reached the supplier: nothing to cancel

  // The mail server is back and the retry comes due: nothing goes out, no new link
  flaky.clear();
  await makeDue({ _id: send._id });
  await outbox.processPending();
  expect(mailsTo(to, ORDER)).toBe(1); // only the first, failed try
  expect((await OutboxEvent.findById(send._id).lean()).status).toBe('done');
  now = await poOf(po);
  expect(now.emailStatus).toBe('not_sent');
  expect(await PoSupplierLink.countDocuments({ purchaseOrder: po._id, active: true })).toBe(0);
});

test('2. PO put on hold while its email waits: the retry sends nothing, no hold notice is due; after resuming, Email PO again sends it', async () => {
  const to = await emailOf(K.s2);
  flaky.add(to);
  const po = await sentPo(K.s2);
  const send = await OutboxEvent.findOne({ type: 'po.sendOrder', 'payload.poId': idOf(po) }).lean();
  await K.SUPER.ok.post(`/inventory/purchase-order/${po._id}/hold`, { reason: 'client payment pending' });
  flaky.clear();
  // This time the retry runs first (older event), then the hold notice
  await makeDue({ _id: send._id });
  await outbox.processPending();
  const held = await poOf(po);
  expect(held.emailStatus).toBe('not_sent');
  expect(held.emailError).toMatch(/put on hold before it went out/);
  expect(mailsTo(to, ORDER)).toBe(1);
  expect(mailsTo(to, /^(On hold|Still on hold)/)).toBe(0);

  await K.SUPER.ok.post(`/inventory/purchase-order/${po._id}/resume`, { note: 'paid' });
  await outbox.processPending();
  expect(mailsTo(to, /^Resumed/)).toBe(0); // it never had the order
  const again = await K.SUPER.post(`/inventory/purchase-order/${po._id}/resend-email`);
  expect(again.status).toBe(200);
  expect((await poOf(po)).emailStatus).toBe('sent');
  expect(mockSend.mock.calls.at(-1)[0].attachments[0].filename).toMatch(/\.pdf$/);
});

test('2. PO cancelled while its email is on its way: the cancellation found it "sending", so it is queued again and goes once', async () => {
  const to = await emailOf(K.s3);
  const po = await K.SUPER.ok.post('/inventory/purchase-order', {
    supplier: idOf(K.s3), expectedDeliveryDate: day(9), modeOfTransport: 'road',
    items: [{ itemType: 'other', itemName: K.name('Ink'), quantity: 5, unit: 'Nos', rate: 20, gstPercent: 0 }],
  });
  await K.SUPER.ok.post(`/inventory/purchase-order/${po._id}/submit`);
  // While the PO email is with the mail server, the PO is cancelled and its cancellation runs (and finds "sending")
  duringSend = async () => {
    await PurchaseOrder.collection.updateOne({ _id: new mongoose.Types.ObjectId(idOf(po)) }, { $set: { poStatus: 'cancelled', cancellationReason: 'Client cancelled the job' } });
    const r = await communication.sendCancellationEmail(po._id, 'Client cancelled the job', null);
    expect(r.sent).toBe(0);
  };
  await K.SUPER.ok.post(`/inventory/purchase-order/${po._id}/send-to-vendor`, { sendVia: 'email' });
  expect(mailsTo(to, ORDER)).toBe(1);
  expect(await OutboxEvent.countDocuments({ type: 'po.cancellationEmail', 'payload.poId': idOf(po) })).toBe(1);
  await outbox.processPending();
  expect(mailsTo(to, /^Cancelled/)).toBe(1);
  // Run once more (as a duplicate event would): remembered, not sent twice
  await communication.sendCancellationEmail(po._id, 'Client cancelled the job', null);
  expect(mailsTo(to, /^Cancelled/)).toBe(1);
});

test('4. PO cancellation: a permanent email failure is not retried; a temporary one is, without sending the WhatsApp cancellation again', async () => {
  const reach = async (s) => {
    await K.Supplier.collection.updateOne({ _id: s._id }, { $set: { whatsappNumber: '919800000001', whatsappConsent: { given: true, at: new Date() } } });
    const po = await sentPo(s);
    await PurchaseOrder.collection.updateOne({ _id: new mongoose.Types.ObjectId(idOf(po)) }, { $set: { waStatus: 'sent', waTo: '919800000001' } });
    expect((await poOf(po)).emailStatus).toBe('sent');
    return po;
  };
  const waCancels = (po) => WhatsAppMessage().countDocuments({ docType: 'po', docId: po._id, purpose: 'cancelled' });

  // Permanent: the address is refused for good: one try, the event is done (the PO history shows the failure)
  const a = await reach(K.s1);
  broken.add(await emailOf(K.s1));
  await K.SUPER.ok.post(`/inventory/purchase-order/${a._id}/cancel`, { reason: 'Client cancelled the job' });
  await outbox.processPending();
  const eventOf = (po) => OutboxEvent.findOne({ type: 'po.cancellationEmail', 'payload.poId': { $in: [idOf(po), new mongoose.Types.ObjectId(idOf(po))] } }).lean();
  const evA = await eventOf(a);
  expect(evA).toMatchObject({ status: 'done', attempts: 1 });
  expect(await waCancels(a)).toBe(1);
  expect((await poOf(a)).communicationLog.some((l) => l.type === 'cancel_email_failed')).toBe(true);

  // Temporary: retried; the retry sends only the email (the WhatsApp cancellation went the first time)
  const b = await reach(K.s2);
  const toB = await emailOf(K.s2);
  flaky.add(toB);
  await K.SUPER.ok.post(`/inventory/purchase-order/${b._id}/cancel`, { reason: 'Client cancelled the job' });
  await outbox.processPending();
  const evB = await eventOf(b);
  expect(evB).toMatchObject({ status: 'pending', attempts: 1 });
  expect(evB.lastError).toMatch(/ETIMEDOUT/);
  expect(await waCancels(b)).toBe(1);
  flaky.clear();
  await makeDue({ _id: evB._id });
  await outbox.processPending();
  expect((await OutboxEvent.findById(evB._id).lean()).status).toBe('done');
  expect(await waCancels(b)).toBe(1);
  expect(mailsTo(toB, /^Cancelled/)).toBe(2); // the failed try and the one that went
  expect((await poOf(b)).communicationLog.filter((l) => l.type === 'cancel_email_sent')).toHaveLength(1);
});

// ================================================================== 2 (RFQ)
test('2. RFQ cancelled while an invitation waits for a retry: the retry sends nothing', async () => {
  const to = await emailOf(K.s1);
  flaky.add(to);
  const lines = [[K.name('Board'), 100]];
  const mr = await K.mkMr(lines);
  const rfq = await K.BUYER.ok.post('/inventory/rfq', K.rfqBody(mr, lines, [K.s1, K.s2]));
  await K.BUYER.ok.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'email' });
  const event = await OutboxEvent.findOne({ type: 'rfq.sendInvitations', 'payload.rfqId': idOf(rfq) }).lean();
  expect(event.status).toBe('pending');
  await K.BUYER.ok.post(`/inventory/rfq/${rfq._id}/cancel`, { reason: 'Not needed any more' });
  flaky.clear();
  await makeDue({ _id: event._id });
  await outbox.processPending();
  expect(mockSend.mock.calls.filter(([m]) => m.to === to)).toHaveLength(1); // only the failed first try
  const entry = (await VendorRFQ.findById(rfq._id).lean()).suppliers.find((e) => idOf(e.supplier) === idOf(K.s1));
  expect(entry.emailStatus).toBe('not_sent');
  expect(entry.emailError).toMatch(/RFQ was cancelled before it went out/);
  expect((await OutboxEvent.findById(event._id).lean()).status).toBe('done');
});

// ================================================================== 3
test('3. supplier quotation with an unreadable form field: 400 and its files are not left on the disk', async () => {
  const lines = [[K.name('Board'), 100]];
  const mr = await K.mkMr(lines);
  const rfq = await K.BUYER.ok.post('/inventory/rfq', K.rfqBody(mr, lines, [K.s1, K.s2]));
  await K.BUYER.ok.post(`/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' });
  const entry = (await VendorRFQ.findById(rfq._id).lean()).suppliers[0];
  const { url } = await vendorLinks.getOrCreateLink({ rfqId: rfq._id, supplierEntryId: entry._id, supplierId: entry.supplier });
  const token = String(url).split('/').pop();
  const folder = await vendorPortal.uploadFolderFor(token);
  cleanup.push(folder);
  const filesIn = () => (fs.existsSync(folder) ? fs.readdirSync(folder) : []);
  for (const payload of ['{not json', 'null', '0']) { // eslint-disable-line no-restricted-syntax
    // eslint-disable-next-line no-await-in-loop
    const res = await request(server).post(`/vendor-quote/api/${token}/quote`)
      .field('payload', payload)
      .attach('attachments', Buffer.from('%PDF-1.4 quote'), { filename: 'quote.pdf', contentType: 'application/pdf' });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/could not be read/);
  }
  const end = Date.now() + 3000;
  while (filesIn().length && Date.now() < end) await new Promise((r) => setTimeout(r, 50)); // eslint-disable-line no-await-in-loop
  expect(filesIn()).toEqual([]);
});

// ================================================================== 5 + 6
test('5. MR / RFQ / PO files on the server disk are not served by the public /uploads route (only by the logged-in download)', async () => {
  expect(storage.isCloud()).toBe(false);
  const po = await sentPo(K.s1, 'manual');
  const owner = await userWith(await mkRole('Super Admin files'), 'Owner');
  const up = await request(server).post(`/admin/inventory/attachments/po/${po._id}`).set('Authorization', `Bearer ${owner.token}`)
    .attach('file', Buffer.from('%PDF-1.4 drawing'), 'Drawing.pdf');
  expect(up.status).toBe(200);
  cleanup.push(path.join(UPLOADS, 'attachments', 'po', idOf(po)));
  const { key } = (await poOf(po)).attachments[0];
  expect(key).toMatch(/^attachments\/po\//);
  expect(fs.existsSync(storage.diskPath(key))).toBe(true);
  for (const p of [`/uploads/${key}`, `/uploads/${key.replace(/^attachments/, '%61ttachments')}`, `/uploads/./${key}`]) { // eslint-disable-line no-restricted-syntax
    // eslint-disable-next-line no-await-in-loop
    expect((await request(server).get(p)).status).toBe(404);
  }
  const got = await request(server).get(`/admin/inventory/attachments/po/${po._id}/${up.body.data[0]._id}/download`).set('Authorization', `Bearer ${owner.token}`)
    .buffer(true).parse((res, cb) => { const d = []; res.on('data', (c) => d.push(c)); res.on('end', () => cb(null, Buffer.concat(d))); });
  expect(got.status).toBe(200);
  expect(got.body.toString()).toBe('%PDF-1.4 drawing');
});

test('6. MR files: the create right adds / removes them only on one\'s own MR; the update right on any MR', async () => {
  const mr = await K.mkMr([[K.name('Glue'), 5]], { send: false });
  cleanup.push(path.join(UPLOADS, 'attachments', 'mr', idOf(mr)));
  const creatorRole = await mkRole('MR creator', ['materialRequisition_create', 'materialRequisition_read']);
  const mine = await userWith(creatorRole, 'Requester');
  const other = await userWith(creatorRole, 'Colleague');
  const updater = await userWith(await mkRole('MR editor', ['materialRequisition_update', 'materialRequisition_read']), 'Editor');
  await MR().collection.updateOne({ _id: new mongoose.Types.ObjectId(idOf(mr)) }, { $set: { requestedBy: mine._id } });
  const attach = (who, name) => request(server).post(`/admin/inventory/attachments/mr/${mr._id}`).set('Authorization', `Bearer ${who.token}`).attach('file', Buffer.from('%PDF-1.4'), name);
  const remove = (who, fileId) => request(server).delete(`/admin/inventory/attachments/mr/${mr._id}/${fileId}`).set('Authorization', `Bearer ${who.token}`);

  const own = await attach(mine, 'mine.pdf');
  expect(own.status).toBe(200);
  const fileId = own.body.data[0]._id;
  const refused = await attach(other, 'other.pdf');
  expect(refused.status).toBe(403);
  expect(refused.body.message).toMatch(/only on your own MR/);
  const removeRefused = await remove(other, fileId);
  expect(removeRefused.status).toBe(403);
  expect(fs.existsSync(storage.diskPath((await MR().collection.findOne({ _id: new mongoose.Types.ObjectId(idOf(mr)) })).attachments[0].key))).toBe(true);
  expect((await attach(updater, 'editor.pdf')).status).toBe(200);
  expect((await remove(updater, fileId)).status).toBe(200);
  const second = (await attach(mine, 'again.pdf')).body.data.find((f) => f.fileName === 'again.pdf');
  expect((await remove(mine, second._id)).status).toBe(200);
});

// ================================================================== 7
test('7. /admin/upload: no folder outside uploads/, no web page / script / SVG (also the public feedback upload); /uploads never runs an uploaded page', async () => {
  const who = await userWith(await mkRole('Any user'), 'Uploader');
  const up = (folder, name, content = '%PDF-1.4') => request(server).post(`/admin/upload?folderName=${encodeURIComponent(folder)}`)
    .set('Authorization', `Bearer ${who.token}`).attach('files', Buffer.from(content), name);

  const escape = `../reviewfix-escape-${Date.now()}`;
  const bad = await up(escape, 'a.pdf');
  expect(bad.status).toBe(400);
  expect(bad.body.errors[0]).toMatch(/Invalid folder name/);
  expect(fs.existsSync(path.resolve(UPLOADS, escape))).toBe(false);
  expect((await up('/etc/../../x', 'a.pdf')).status).toBe(400);

  for (const name of ['page.html', 'page.HTM', 'app.js', 'logo.svg', 'data.xml', 'x.xhtml']) { // eslint-disable-line no-restricted-syntax
    // eslint-disable-next-line no-await-in-loop
    const res = await up(TEST_FOLDER, name, '<script>alert(1)</script>');
    expect([name, res.status]).toEqual([name, 400]);
    expect(res.body.errors[0]).toMatch(/cannot be uploaded/);
  }
  expect(fs.existsSync(path.join(UPLOADS, TEST_FOLDER)) ? fs.readdirSync(path.join(UPLOADS, TEST_FOLDER)) : []).toEqual([]);
  // The public artwork feedback upload (no login) uses the same uploader (its folder is made before the file is
  // refused: removed again when this test made it)
  const feedbackDir = path.join(UPLOADS, 'artwork-feedback-attachments');
  if (!fs.existsSync(feedbackDir)) emptyDirs.push(feedbackDir);
  const pub = await request(server).post('/api/public/upload-feedback').attach('files', Buffer.from('<script>alert(1)</script>'), 'x.html');
  expect(pub.status).toBe(400);
  expect(fs.existsSync(feedbackDir) ? fs.readdirSync(feedbackDir) : []).toEqual([]);

  // What the team's screens upload still works, and is served with nosniff
  const ok = await up(TEST_FOLDER, 'Artwork page.pdf');
  expect(ok.status).toBe(200);
  expect(ok.body.files[0]).toMatch(new RegExp(`^${TEST_FOLDER}/\\d+-Artwork_page\\.pdf$`));
  const served = await request(server).get(`/uploads/${ok.body.files[0]}`);
  expect(served.status).toBe(200);
  expect(served.headers['x-content-type-options']).toBe('nosniff');
  expect(served.headers['content-disposition']).toBeUndefined();

  // A page stored before this rule: a sandboxed download, never a page of this address
  fs.writeFileSync(path.join(UPLOADS, TEST_FOLDER, 'old.html'), '<script>alert(1)</script>');
  for (const p of ['old.html', 'old%2Ehtml']) { // eslint-disable-line no-restricted-syntax
    // eslint-disable-next-line no-await-in-loop
    const old = await request(server).get(`/uploads/${TEST_FOLDER}/${p}`);
    expect(old.status).toBe(200);
    expect(old.headers['content-disposition']).toBe('attachment');
    expect(old.headers['content-security-policy']).toMatch(/sandbox/);
  }
});

// ================================================================== 8
describe('8. who may give which rights', () => {
  let superRole; let adminRole; let clerkRole; let managerRole; let E; let A; let S; let T;
  beforeEach(async () => {
    superRole = await mkRole('Super Admin', []);
    adminRole = await mkRole('Admin Team', ['user_read', 'user_update']);
    clerkRole = await mkRole('Clerk', ['user_read']);
    managerRole = await mkRole('Manager', ['user_read', 'purchaseOrder_approve']);
    E = await userWith(await mkRole('HR', ['user_read', 'user_update', 'user_create']), 'Hr');
    A = await userWith(adminRole, 'Admin');
    S = await userWith(superRole, 'Owner');
    T = await userWith(clerkRole, 'Target');
  });
  const rolesOf = async (u) => (await User.findById(u._id).lean()).roles.map(String);

  test('a user manager without the rights: no Super Admin / Admin role, no right he does not hold (himself included)', async () => {
    const toSuper = await E.api.put(`/user/${E.id}`, { roles: [idOf(superRole)] });
    expect(toSuper.status).toBe(403);
    expect(toSuper.body.message).toMatch(/Only a Super Admin/);
    expect((await E.api.put(`/user/${T.id}`, { roles: [idOf(adminRole)] })).body.message).toMatch(/Only an Admin/);
    const manager = await E.api.put(`/user/${T.id}`, { roles: [idOf(managerRole)] });
    expect(manager.status).toBe(403);
    expect(manager.body.message).toMatch(/purchaseOrder_approve/);
    expect(await rolesOf(T)).toEqual([idOf(clerkRole)]);
    // Rights he holds: fine (the screen sends the whole list each time)
    expect((await E.api.put(`/user/${E.id}`, { extraPermissions: ['user_read'] })).status).toBe(200);
    const extra = await E.api.put(`/user/${E.id}`, { extraPermissions: ['user_read', 'purchaseOrder_approve'] });
    expect(extra.status).toBe(403);
    expect((await E.api.put(`/user/${T.id}/permissions`, { extraPermissions: ['vendorRFQ_create'] })).status).toBe(403);
    // Lifting a revoked right is giving it; revoking more is not limited
    await User.collection.updateOne({ _id: T._id }, { $set: { revokedPermissions: ['purchaseOrder_approve'] } });
    expect((await E.api.put(`/user/${T.id}`, { revokedPermissions: [] })).status).toBe(403);
    expect((await E.api.put(`/user/${T.id}`, { revokedPermissions: ['purchaseOrder_approve', 'user_read'] })).status).toBe(200);
    // Plain roles whose rights he holds: fine; a new user with the Super Admin role: refused
    expect((await E.api.put(`/user/${T.id}`, { roles: [idOf(clerkRole)], name: 'Target Renamed' })).status).toBe(200);
    const created = await E.api.post('/user', { name: 'New Person', email: `new${Date.now()}@example.com`, roles: [idOf(superRole)] });
    expect([created.status, created.body.message]).toEqual([403, expect.stringMatching(/Only a Super Admin/)]);
    expect(await User.countDocuments({ name: 'New Person' })).toBe(0);
    const plain = await E.api.post('/user', { name: 'New Clerk', email: `clerk${Date.now()}@example.com`, roles: [idOf(clerkRole)] });
    expect([plain.status, plain.body.message]).toEqual([201, expect.any(String)]);
  });

  test("the team's Admins assign roles and rights as before, but not the Super Admin role or a Super Admin's password", async () => {
    expect((await A.api.put(`/user/${T.id}`, { roles: [idOf(managerRole)], extraPermissions: ['vendorRFQ_create'] })).status).toBe(200);
    expect(await rolesOf(T)).toEqual([idOf(managerRole)]);
    expect((await A.api.put(`/user/${T.id}`, { roles: [idOf(adminRole)] })).status).toBe(200);
    expect((await A.api.put(`/user/${T.id}`, { roles: [idOf(superRole)] })).status).toBe(403);
    expect((await A.api.put(`/user/${S.id}`, { roles: [idOf(clerkRole)] })).status).toBe(403);
    expect(await rolesOf(S)).toEqual([idOf(superRole)]);
    expect((await A.api.put(`/user/${S.id}`, { password: 'NewSecret@123' })).status).toBe(403);
    expect((await A.api.post(`/user/${S.id}/reset-password`)).status).toBe(403);
    // A normal user's password reset is unchanged: the new password comes back for the admin to pass on
    const reset = await A.api.post(`/user/${T.id}/reset-password`);
    expect(reset.status).toBe(200);
    expect(typeof reset.body.data.newPassword).toBe('string');
    // The Super Admin gives the Super Admin role
    expect((await S.api.put(`/user/${T.id}`, { roles: [idOf(superRole)] })).status).toBe(200);
    expect(await rolesOf(T)).toEqual([idOf(superRole)]);
  });
});

// ================================================================== 9
test('9. "Route not found" (answer and log) never carries a supplier link token or ?token=', async () => {
  const spy = jest.spyOn(logger, 'error').mockImplementation(() => {});
  const linkToken = `Ab3${'x'.repeat(40)}`;
  const jwtLike = 'eyJhbGciOiJIUzI1NiJ9.eyJpZCI6IjEifQ.c2lnbmF0dXJl';
  const cases = [
    [`/vendor-quote/api/${linkToken}/nothing-here`, linkToken],
    [`/vendor-po/api/${linkToken}/x/y`, linkToken],
    [`/no-such-page?token=${jwtLike}&x=1`, jwtLike],
    [`/no-such-page/${jwtLike}`, jwtLike],
  ];
  for (const [url, secret] of cases) { // eslint-disable-line no-restricted-syntax
    // eslint-disable-next-line no-await-in-loop
    const res = await request(server).get(url);
    expect(res.status).toBe(404);
    expect(res.body.message).toMatch(/^Route not found: GET /);
    expect(res.body.message).toContain('[hidden]');
    expect(res.body.message).not.toContain(secret);
  }
  const logged = JSON.stringify(spy.mock.calls);
  expect(logged).toMatch(/Route not found/);
  cases.forEach(([, secret]) => expect(logged).not.toContain(secret));
  // A record id and the route stay readable
  expect((await request(server).get('/no-such-page/652f1c2b9a1e4b0012345678')).body.message).toBe('Route not found: GET /no-such-page/652f1c2b9a1e4b0012345678');
  spy.mockRestore();
});

// ================================================================== 10
test('10. CORS: localhost origins only outside production; the listed sites always', () => {
  const allowed = (cfg, origin) => new Promise((resolve) => cfg.origin(origin, (err, ok) => resolve(!err && ok === true)));
  const load = (env) => {
    const before = { NODE_ENV: process.env.NODE_ENV, MONGO_URI: process.env.MONGO_URI };
    process.env.NODE_ENV = env;
    process.env.MONGO_URI = before.MONGO_URI || 'mongodb://127.0.0.1:1/unused'; // app.config insists on it in production
    let cfg;
    jest.isolateModules(() => { cfg = require('../../config/cors.config'); }); // eslint-disable-line global-require
    process.env.NODE_ENV = before.NODE_ENV;
    if (before.MONGO_URI === undefined) delete process.env.MONGO_URI; else process.env.MONGO_URI = before.MONGO_URI;
    return cfg;
  };
  const prod = load('production');
  const dev = load('test');
  return Promise.all([
    allowed(prod, 'http://localhost:5173'), allowed(prod, 'http://localhost:5174'), allowed(prod, 'http://localhost:3004'), allowed(prod, 'http://localhost:4004'),
    allowed(prod, 'https://erp.parthoffset.shridaay.com'), allowed(prod, 'https://erpuat.parthoffset.shridaay.com'), allowed(prod, 'https://evil.example'),
    allowed(dev, 'http://localhost:5173'), allowed(dev, 'http://localhost:3004'),
  ]).then((r) => expect(r).toEqual([false, false, false, false, true, true, false, true, true]));
});

test('8b. roles: a role manager gives a role only rights he holds and never an "admin" name; an Admin may', async () => {
  const { makeUser } = require('../helpers/http');
  const rm = await makeUser({ name: 'Rolemgr', permissions: ['role_read', 'role_create', 'role_update'] });
  const R = api(rm);
  const own = idOf(rm.role);
  // His own role: no right he does not hold, no "admin" name (it would pass every route check)
  const more = await R.put(`/role/${own}`, { permissions: ['role_read', 'role_create', 'role_update', 'purchaseOrder_approve'] });
  expect([more.status, more.body.message]).toEqual([403, expect.stringMatching(/purchaseOrder_approve/)]);
  const viaAdd = await R.post(`/role/${own}/permissions`, { permissions: ['purchaseOrder_approve'] });
  expect(viaAdd.status).toBe(403);
  const renamed = await R.put(`/role/${own}`, { roleName: 'Store Admin' });
  expect([renamed.status, renamed.body.message]).toEqual([403, expect.stringMatching(/Only an Admin/)]);
  expect((await Role.findById(own).lean())).toMatchObject({ roleName: rm.role.roleName, permissions: ['role_read', 'role_create', 'role_update'] });
  // Rights he holds: fine
  expect((await R.post('/role', { roleName: `Helpers ${Date.now()}`, permissions: ['role_read'] })).status).toBe(201);
  expect((await R.post('/role', { roleName: `Buyers ${Date.now()}`, permissions: ['purchaseOrder_approve'] })).status).toBe(403);
  // A Super Admin may do both
  const boss = api(await makeUser({ name: 'Boss', superAdmin: true }));
  expect((await boss.put(`/role/${own}`, { roleName: 'Store Admin', permissions: ['role_read', 'purchaseOrder_approve'] })).status).toBe(200);
});
