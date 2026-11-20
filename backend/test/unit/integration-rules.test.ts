/**
 * The outside world's rules without a database or any network: the email allowlist (the current app's mailGuard),
 * the settings and their defaults (everything off), the WhatsApp switch, Meta's request as the adapter would send it
 * (to a fake fetch only), the approved templates' shapes, phone numbers, which failures are worth another try; the
 * account emails (a link, never a password) and the return emails (no link).
 */
import ExcelJS from 'exceljs';
import { describe, expect, inject, test } from 'vitest';
import { requisitionsShown } from '../../src/integration/pdf/document-pdfs';
import { loadEnv } from '../../src/config/env';
import { toXlsx, XLSX_MAX_ROWS, XlsxColumn, xlsxFileName } from '../../src/integration/excel/xlsx';
import * as T from '../../src/integration/mail/email-templates';
import { duration } from '../../src/integration/mail/format';
import { guardRecipients, mailboxOf } from '../../src/integration/mail/mail-guard';
import { isTemporary } from '../../src/integration/mail/mail-transport';
import * as W from '../../src/integration/whatsapp/whatsapp-templates';
import { MetaCloudWhatsApp, normalizePhone, templateParam, WHATSAPP_OFF, whatsAppTransportFor } from '../../src/integration/whatsapp/whatsapp-transport';

const ALLOWED = ['patelaryan2707@gmail.com'];
const env = (extra: Record<string, string> = {}) => loadEnv({ NODE_ENV: 'test', DATABASE_URL: inject('databaseUrl'), JWT_SECRET: 'test-secret-that-is-at-least-32-characters-long', ...extra });

describe('the email allowlist', () => {
  test('a +tag of an allowed address counts as it; every other to / cc / bcc address is dropped', () => {
    expect(mailboxOf(' PatelAryan2707+Store@Gmail.com ')).toBe('patelaryan2707@gmail.com');
    expect(guardRecipients({ to: 'patelaryan2707+store@gmail.com', cc: ['hetnpatel2004@gmail.com', 'PatelAryan2707+Accounts@gmail.com'], bcc: 'hetnpatel2004+audit@gmail.com' }, ALLOWED)).toEqual({
      to: ['patelaryan2707+store@gmail.com'], cc: ['PatelAryan2707+Accounts@gmail.com'], bcc: [], blocked: ['hetnpatel2004@gmail.com', 'hetnpatel2004+audit@gmail.com'], nobody: false,
    });
    // Addresses written with names, several in one field
    expect(guardRecipients({ to: 'Store <patelaryan2707@gmail.com>, Het <hetnpatel2004@gmail.com>' }, ALLOWED)).toMatchObject({ to: ['patelaryan2707@gmail.com'], blocked: ['hetnpatel2004@gmail.com'] });
  });

  test('only a cc allowed: it becomes the "to"; nobody left: not sent; a bcc alone is enough', () => {
    expect(guardRecipients({ to: 'hetnpatel2004+shree@gmail.com', cc: ['patelaryan2707+a@gmail.com', 'patelaryan2707+b@gmail.com'] }, ALLOWED)).toEqual({
      to: ['patelaryan2707+a@gmail.com'], cc: ['patelaryan2707+b@gmail.com'], bcc: [], blocked: ['hetnpatel2004+shree@gmail.com'], nobody: false,
    });
    expect(guardRecipients({ to: 'hetnpatel2004@gmail.com', cc: ['hetnpatel2004+cc@gmail.com'] }, ALLOWED)).toMatchObject({ to: [], cc: [], nobody: true });
    expect(guardRecipients({ to: 'hetnpatel2004@gmail.com', bcc: 'patelaryan2707@gmail.com' }, ALLOWED)).toMatchObject({ to: [], bcc: ['patelaryan2707@gmail.com'], nobody: false });
  });

  test('not set: no change (both addresses go)', () => {
    expect(guardRecipients({ to: 'hetnpatel2004@gmail.com', cc: ['patelaryan2707@gmail.com'] }, [])).toEqual({
      to: ['hetnpatel2004@gmail.com'], cc: ['patelaryan2707@gmail.com'], bcc: [], blocked: [], nobody: false,
    });
  });
});

describe('the account and return emails', () => {
  const x: T.Ctx = { company: { name: 'Acme Cartons', address: '5 Ring Road, Ahmedabad 380015', email: 'patelaryan2707+purchase@gmail.com' }, timeZone: 'Asia/Kolkata' };
  const URL = 'https://erp.example.test/admin/resetpassword/acme.' + 'a'.repeat(64);

  test('how long a link works, in words', () => {
    expect([duration(60), duration(72 * 60), duration(30), duration(90), duration(1)]).toEqual(['1 hour', '72 hours', '30 minutes', '90 minutes', '1 minute']);
  });

  test('the welcome: the user name and a "Set your password" link with its validity, no credentials; the reset: its validity', () => {
    const w = T.welcome(x, { name: 'Shubh Dave', userName: 'shubh', url: URL, validFor: '72 hours' });
    expect(w.subject).toBe('Welcome to Acme Cartons ERP - Set Your Password');
    for (const piece of ['Shubh Dave', 'shubh', 'Set your password', `href="${URL}"`, 'valid for 72 hours']) expect(w.html).toContain(piece);
    expect(w.text).toBe(`Hello Shubh Dave,\n\nWelcome to Acme Cartons ERP. Your account is ready.\n\nUsername: shubh\nSet your password (the link works once, valid for 72 hours):\n${URL}\n\nAcme Cartons ERP`);
    expect(w.html + w.text).not.toMatch(/Password:|credentials are given/i);
    const r = T.passwordReset(x, { name: 'shubh', resetUrl: URL, validFor: '30 minutes' });
    expect(r.html).toContain('This link is valid for 30 minutes');
    expect(r.text).toContain(`Set a new password here (valid for 30 minutes):\n${URL}`);
  });

  test('the return notice and the replacement reminder carry no link (the supplier answers by email)', () => {
    const pr: T.ReturnFacts = {
      number: 'PR-2026-0001', date: '2026-10-30', poNumber: 'PO-2026-0001', grnNumber: 'GRN-2026-0001', promisedDate: null,
      supplier: { name: 'Gujarat Board House', city: 'Ahmedabad' }, lines: [{ itemName: 'Art Card', quantity: 300, uom: 'Sheets', reason: 'GSM not matching', rate: 8.74, gstPercent: 12, taxableAmount: 2622 }],
      taxableAmount: 2622, cgstAmount: 157.32, sgstAmount: 157.32, igstAmount: 0, isInterState: false, totalAmount: 2936.64,
    };
    const buyer = { name: 'Mohan', email: 'patelaryan2707+mohan@gmail.com' };
    for (const m of [T.purchaseReturnNotice(x, { pr, note: null, buyer }), T.replacementReminder(x, { pr, late: false, stillToCome: '300 Sheets', buyer })]) {
      expect(m.html).not.toMatch(/href="(?!mailto:)/);
      expect(m.text).not.toMatch(/https?:\/\//);
    }
    const n = T.purchaseReturnNotice(x, { pr, note: null, buyer });
    expect(n.html).toContain('Please reply to this email with your choice');
    expect(n.html).toContain('₹2,936.64');
    // No promised date: still due, never "by -"
    expect(T.replacementReminder(x, { pr, late: false, stillToCome: '300 Sheets', buyer }).text).toContain('Replacement goods for return PR-2026-0001 are still to come. This is a reminder.');
    expect(T.replacementReminder(x, { pr: { ...pr, promisedDate: '2026-10-29' }, late: true, stillToCome: '300 Sheets', buyer }).subject).toBe('Overdue: replacement for PR-2026-0001');
  });
});

describe('the settings', () => {
  test('everything is off unless it is set: email disabled, no allowlist, WhatsApp off, files off, the scheduler off', () => {
    const e = env();
    expect([e.MAIL_TRANSPORT, e.MAIL_ALLOWED_RECIPIENTS, e.WHATSAPP_ENABLED, e.WHATSAPP_TRANSPORT, e.FILE_STORAGE, e.SCHEDULER]).toEqual(['disabled', [], 'false', 'disabled', 'disabled', 'false']);
  });

  test('the allowlist: lower case, each once; a value that is not an email address stops the start', () => {
    expect(env({ MAIL_ALLOWED_RECIPIENTS: ' PatelAryan2707@gmail.com,hetnpatel2004@gmail.com, patelaryan2707@gmail.com ,' }).MAIL_ALLOWED_RECIPIENTS).toEqual(['patelaryan2707@gmail.com', 'hetnpatel2004@gmail.com']);
    expect(() => env({ MAIL_ALLOWED_RECIPIENTS: 'patelaryan2707@gmail.com, not-an-address' })).toThrow('MAIL_ALLOWED_RECIPIENTS: not an email address: not-an-address');
  });

  test('the in-memory doubles only in tests; disk files need their folder', () => {
    expect(() => env({ NODE_ENV: 'production', MAIL_TRANSPORT: 'memory' })).toThrow('MAIL_TRANSPORT: memory is for the tests only (NODE_ENV=test)');
    expect(() => env({ FILE_STORAGE: 'disk' })).toThrow('FILE_STORAGE_DIR: required when FILE_STORAGE=disk');
  });
});

describe('WhatsApp', () => {
  test('the switch: off unless WHATSAPP_ENABLED=true, whatever the transport; then the transport', async () => {
    const off = whatsAppTransportFor(env({ WHATSAPP_TRANSPORT: 'memory' }));
    expect([off.kind, off.offReason]).toEqual(['disabled', WHATSAPP_OFF]);
    await expect(off.send({ to: '919825012345', language: 'en', template: 'po_on_hold', bodyParams: ['a', 'b', 'c'] })).rejects.toThrow(WHATSAPP_OFF);
    expect(whatsAppTransportFor(env({ WHATSAPP_ENABLED: 'true', WHATSAPP_TRANSPORT: 'memory' })).kind).toBe('memory');
    expect(whatsAppTransportFor(env({ WHATSAPP_ENABLED: 'true' })).kind).toBe('disabled');
  });

  test('Meta\'s request (to a fake fetch, nothing leaves): the PDF uploaded first as the header, the values, the button; its failures', async () => {
    const calls: { url: string; body: unknown; auth: string }[] = [];
    const answers = [{ ok: true, status: 200, body: { id: 'media-1' } }, { ok: true, status: 200, body: { messages: [{ id: 'wamid.1' }] } }];
    const fakeFetch = async (url: string, init: { headers: Record<string, string>; body: string | FormData }) => {
      calls.push({ url, body: typeof init.body === 'string' ? JSON.parse(init.body) : 'form', auth: init.headers.Authorization });
      const a = answers.shift() ?? { ok: false, status: 429, body: { error: { code: 131056, message: 'Pair rate limit hit' } } };
      return { ok: a.ok, status: a.status, json: async () => a.body };
    };
    const meta = new MetaCloudWhatsApp({ phoneNumberId: '123', token: 'not-a-real-token', version: 'v23.0', base: 'http://127.0.0.1:9' }, fakeFetch);
    const m = W.poOrder({ supplierName: 'Gujarat Board House', number: 'PO-2026-0001', companyName: 'Acme Cartons', totalAmount: 49790.5, deliveryDate: '2026-11-06', linkPath: '/public/purchase-order/acme/abc123' });
    expect(await meta.send({ ...m, to: '919825012345', language: 'en', document: { content: Buffer.from('%PDF-1.7'), fileName: 'PO-2026-0001.pdf', mimeType: 'application/pdf' } })).toEqual({ messageId: 'wamid.1' });
    expect(calls.map((c) => [c.url, c.auth])).toEqual([['http://127.0.0.1:9/v23.0/123/media', 'Bearer not-a-real-token'], ['http://127.0.0.1:9/v23.0/123/messages', 'Bearer not-a-real-token']]);
    expect(calls[1].body).toEqual({
      messaging_product: 'whatsapp', recipient_type: 'individual', to: '919825012345', type: 'template',
      template: { name: 'po_order', language: { code: 'en' }, components: [
        { type: 'header', parameters: [{ type: 'document', document: { id: 'media-1', filename: 'PO-2026-0001.pdf' } }] },
        { type: 'body', parameters: ['Gujarat Board House', 'PO-2026-0001', 'Acme Cartons', '₹49,790.50', '06 Nov 2026', 'Please quote PO-2026-0001 on your invoice and delivery challan.'].map((text) => ({ type: 'text', text })) },
        { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: 'acme/abc123' }] },
      ] },
    });
    // Meta's throttling: worth another try; a number not on WhatsApp: not
    await expect(meta.send({ ...W.poHoldNotice({ supplierName: 'x', number: 'PO-1', companyName: 'y', kind: 'held' }), to: '919825012345', language: 'en' })).rejects.toMatchObject({ temporary: true, message: 'Pair rate limit hit (code 131056)' });
    const refusing = new MetaCloudWhatsApp({ phoneNumberId: '123', token: 't', version: 'v23.0', base: 'http://127.0.0.1:9' }, async () => ({ ok: false, status: 400, json: async () => ({ error: { code: 131030, message: 'Recipient phone number not in allowed list' } }) }));
    await expect(refusing.send({ ...W.poHoldNotice({ supplierName: 'x', number: 'PO-1', companyName: 'y', kind: 'held' }), to: '919825012345', language: 'en' })).rejects.toMatchObject({ temporary: false });
  });

  test('another approved version of a template (WHATSAPP_TEMPLATE_NAMES): sent under its name, the rest as they are', async () => {
    expect(env({ WHATSAPP_TEMPLATE_NAMES: 'rfq_request=rfq_request_v2, rfq_reminder=rfq_reminder_v2' }).WHATSAPP_TEMPLATE_NAMES).toEqual({ rfq_request: 'rfq_request_v2', rfq_reminder: 'rfq_reminder_v2' });
    expect(() => env({ WHATSAPP_TEMPLATE_NAMES: 'rfq_request' })).toThrow(/not a template name pair: rfq_request/);
    const sent: string[] = [];
    const fake = async (_url: string, init: { body: string | FormData }) => { sent.push(JSON.parse(String(init.body)).template.name); return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.2' }] }) }; };
    const meta = new MetaCloudWhatsApp({ phoneNumberId: '123', token: 't', version: 'v23.0', base: 'http://127.0.0.1:9', names: { rfq_request: 'rfq_request_v2' } }, fake);
    await meta.send({ ...W.rfqRequest({ supplierName: 's', companyName: 'c', number: 'RFQ-1', lines: [], quoteDeadline: '2026-11-04', linkPath: '/public/supplier-quote/acme/abc' }), to: '919825012345', language: 'en' });
    await meta.send({ ...W.poHoldNotice({ supplierName: 'x', number: 'PO-1', companyName: 'y', kind: 'held' }), to: '919825012345', language: 'en' });
    expect(sent).toEqual(['rfq_request_v2', 'po_on_hold']);
  });

  test('the eleven approved templates: each builder fits its shape; values without new lines', () => {
    const link = '/public/supplier-quote/acme/abc';
    const built = [
      [W.rfqRequest({ supplierName: 's', companyName: 'c', number: 'RFQ-1', lines: [{ itemName: 'Art Card', quantity: 3000, uom: 'Sheets' }], quoteDeadline: '2026-11-04', linkPath: link }), false],
      [W.rfqReminder({ supplierName: 's', number: 'RFQ-1', quoteDeadline: '2026-11-04', linkPath: link }), false],
      [W.rfqDeadline({ supplierName: 's', number: 'RFQ-1', quoteDeadline: '2026-11-04', linkPath: link }), false],
      [W.rfqWithdrawn({ supplierName: 's', number: 'RFQ-1' }), false],
      [W.poOrder({ supplierName: 's', number: 'PO-1', companyName: 'c', totalAmount: 1, deliveryDate: null, linkPath: link }), true],
      [W.poRevised({ supplierName: 's', number: 'PO-1', revision: 2, previousTotal: 1, reason: null, totalAmount: 2, deliveryDate: null, linkPath: link }), true],
      [W.poCancelled({ supplierName: 's', number: 'PO-1', companyName: 'c' }), false],
      [W.poHoldNotice({ supplierName: 's', number: 'PO-1', companyName: 'c', kind: 'held' }), false],
      [W.poHoldNotice({ supplierName: 's', number: 'PO-1', companyName: 'c', kind: 'reminder', since: '2026-10-27' }), false],
      [W.poHoldNotice({ supplierName: 's', number: 'PO-1', companyName: 'c', kind: 'resumed' }), false],
      [W.poDeliveryReminder({ supplierName: 's', number: 'PO-1', companyName: 'c', dueDate: '2026-10-27' }), false],
    ] as const;
    expect(new Set(built.map(([m]) => m.template)).size).toBe(11);
    for (const [m, pdf] of built) expect(() => W.checkShape(m, pdf)).not.toThrow();
    expect(() => W.checkShape({ template: 'po_on_hold', bodyParams: ['a'] }, false)).toThrow('po_on_hold takes 3 values, not 1');
    expect(templateParam('line one\nline two\t     end')).toBe('line one line two   end');
    expect(templateParam('')).toBe('-');
  });

  test('numbers in WhatsApp\'s form (country code, digits only)', () => {
    expect(['98250 12345', '+91 98250-12345', '098250 12345', '0091 9825012345', '12345', ''].map((n) => normalizePhone(n))).toEqual(['919825012345', '919825012345', '919825012345', '919825012345', '', '']);
  });
});

test('mail failures worth another try: network trouble and 4xx; not a refused address or login (5xx)', () => {
  expect([
    { code: 'ETIMEDOUT', message: 'Connection timeout' }, { responseCode: 421, message: 'Try again later' }, { message: 'socket hang up' },
    { responseCode: 550, message: '550 No such user' }, { responseCode: 535, message: 'Authentication failed' },
  ].map(isTemporary)).toEqual([true, true, true, false, false]);
});

describe('the Excel exporter', () => {
  interface Row { number: string; total: number | string | null; due: string | null; at: Date; tags: string[]; ok: boolean }
  const columns: XlsxColumn<Row>[] = [
    { header: 'PO No.', value: 'number' },
    { header: 'Total', value: 'total', type: 'money' },
    { header: 'Due', value: 'due', type: 'date' },
    { header: 'Sent at', value: 'at', type: 'datetime' },
    { header: 'Tags', value: (r) => r.tags },
    { header: 'Done', value: 'ok' },
  ];
  const rows: Row[] = [
    { number: 'PO-2026-0001', total: 49790.5, due: '2026-11-06', at: new Date('2026-10-30T10:15:00Z'), tags: ['paper', 'urgent'], ok: true },
    { number: '=HYPERLINK("x")', total: null, due: null, at: new Date('2026-10-31T00:00:00Z'), tags: [], ok: false },
  ];

  test('columns plus rows give an .xlsx: headings bold and frozen, numbers as numbers, money with 2 decimals, date-only values that very day', async () => {
    const file = await toXlsx(columns, rows, { sheetName: 'Purchase orders' });
    expect(file.subarray(0, 2).toString()).toBe('PK');
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(file as unknown as ArrayBuffer);
    const sheet = book.getWorksheet('Purchase orders') as ExcelJS.Worksheet;
    expect(sheet.getRow(1).values).toEqual([undefined, 'PO No.', 'Total', 'Due', 'Sent at', 'Tags', 'Done']);
    expect(sheet.getRow(1).font?.bold).toBe(true);
    expect(sheet.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
    const [, a, b] = [0, 2, 3].map((r) => sheet.getRow(r));
    expect(a.getCell(1).value).toBe('PO-2026-0001');
    expect([a.getCell(2).value, a.getCell(2).numFmt]).toEqual([49790.5, '#,##0.00']);
    expect((a.getCell(3).value as Date).toISOString()).toBe('2026-11-06T00:00:00.000Z');
    expect(a.getCell(3).numFmt).toBe('dd-mmm-yyyy');
    expect(a.getCell(5).value).toBe('paper, urgent');
    expect([a.getCell(6).value, b.getCell(6).value]).toEqual(['Yes', 'No']);
    // Empty values stay empty; a text that looks like a formula stays text
    expect([b.getCell(2).value, b.getCell(3).value, b.getCell(5).value]).toEqual([null, null, null]);
    expect(b.getCell(1).value).toBe('=HYPERLINK("x")');
    expect(b.getCell(1).type).toBe(ExcelJS.ValueType.String);
    expect(sheet.rowCount).toBe(3);
  });

  test('the same rows give the same file; too many rows refused; safe file names', async () => {
    expect((await toXlsx(columns, rows)).equals(await toXlsx(columns, rows))).toBe(true);
    await expect(toXlsx(columns, Array.from({ length: XLSX_MAX_ROWS + 1 }, () => rows[0]))).rejects.toThrow(`At most ${XLSX_MAX_ROWS} rows go in one Excel file`);
    expect([xlsxFileName('purchase orders/Oct 2026'), xlsxFileName('report.xlsx'), xlsxFileName('../..')]).toEqual(['purchase-orders-Oct-2026.xlsx', 'report.xlsx', 'export.xlsx']);
  });
});

describe('the PO PDF\'s requisitions box', () => {
  test('up to two MRs named in order; more: the first and how many more (ten jobs\' MRs on one PO no longer run off the box)', () => {
    expect(requisitionsShown(['JMD-2026-0002'])).toBe('JMD-2026-0002');
    expect(requisitionsShown(['JMD-2026-0003', 'JMD-2026-0001'])).toBe('JMD-2026-0001, JMD-2026-0003');
    expect(requisitionsShown(['JMD-2026-0010', 'JMD-2026-0003', 'JMD-2026-0001', 'JMD-2026-0004'])).toBe('JMD-2026-0001 and 3 more');
  });
});
