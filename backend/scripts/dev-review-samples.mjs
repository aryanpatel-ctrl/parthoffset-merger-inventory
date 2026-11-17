/**
 * Sample MRs on the local dev database (parthoffset_dev) to look at the Review page (owner 2026-11-16: "put some content on
 * the local website"): real paper, ink, film and plates from the masters, at three stages (waiting for review, approved and
 * waiting to be sent for RFQ, one item held), with a comment. Runs as claude.test through the screens' API on its own port
 */
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

const require = createRequire(import.meta.url);
const B = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const P = (p) => require(path.join(B, p));
const PORT = 4613;
const env = P('dist/config/env.js').loadEnv({
  NODE_ENV: 'development', PORT: String(PORT), TEST_MODE: 'false', OUTBOX_POLL: 'false',
  DATABASE_URL: 'postgres://parthoffset_platform_app:platform_app_local@localhost:5432/parthoffset_dev',
  JWT_SECRET: randomBytes(32).toString('hex'), DEFAULT_TENANT_CODE: 'parth', MAIL_TRANSPORT: 'disabled', WHATSAPP_ENABLED: 'false', WHATSAPP_TRANSPORT: 'disabled',
  PUBLIC_APP_URL: 'http://localhost:3604', CORS_ORIGINS: 'http://localhost:3604', FILE_STORAGE: 'disk', FILE_STORAGE_DIR: '/tmp/dev-review-files',
});
const app = await P('dist/main.js').createApp(env);
app.use((req, _res, next) => { if (req.url.startsWith('/admin')) req.url = `/compat${req.url}`; next(); });
await app.listen(PORT);
const svc = { db: app.get(P('dist/db/db.service.js').DbService, { strict: false }), auth: app.get(P('dist/modules/auth/auth.service.js').AuthService, { strict: false }) };
const schema = P('dist/db/schema/index.js');
const { eq } = P('node_modules/drizzle-orm/index.js');
const { legacyId } = P('dist/compat/compat-ids.js');
const { Pool } = P('node_modules/pg/lib/index.js');
const owner = new Pool({ connectionString: 'postgres://localhost:5432/parthoffset_dev' });
const [{ tenant_id: tenantId, id: userId }] = (await owner.query(`select tenant_id, id from users where user_name = 'claude.test'`)).rows;
const token = await svc.db.forTenant(tenantId, async (tx) => {
  const [u] = await tx.select({ id: schema.users.id, tokenVersion: schema.users.tokenVersion }).from(schema.users).where(eq(schema.users.id, userId)).limit(1);
  return (await svc.auth.openSession(tx, tenantId, u)).accessToken;
});
const api = async (method, p, data) => {
  const r = await fetch(`http://localhost:${PORT}/admin${p}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: data === undefined ? undefined : JSON.stringify(data) });
  const body = await r.json().catch(() => null);
  if (r.status >= 400 || body?.status === false) throw new Error(`${method} ${p} → ${r.status}: ${body?.message ?? ''}`);
  return body?.data;
};
const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const item = async (code) => (await owner.query('select id, item_type, stock_uom from items where code = $1', [code])).rows[0];
const line = async (code, quantity) => { const i = await item(code); return { itemType: i.item_type === 'films' ? 'other' : i.item_type, item: legacyId(i.id), quantity, unit: i.stock_uom }; };
const mr = async (text, lines, days) => {
  const made = await api('POST', '/inventory/material-requisition', { origin: 'advance_purchase', purpose: { category: 'safety_stock', text }, requestingDepartment: 'production', requiredDate: day(days), urgencyLevel: 'normal', items: await Promise.all(lines.map(([c, q]) => line(c, q))) });
  const id = made._id;
  await api('POST', `/inventory/material-requisition/${id}/submit`);
  return { id, number: made.requisitionNo };
};

const out = [];
const phase = process.argv[2] || 'review';
const supplierId = async (name) => legacyId((await owner.query('select id from suppliers where name = $1', [name])).rows[0].id);
if (phase === 'rfq') {
  try {
    // An RFQ to two paper and film suppliers for MR-2026-0003's approved items, sent, one supplier's quote recorded
    const [{ id: mrUuid }] = (await owner.query(`select id from documents where doc_type = 'MR' and number = 'MR-2026-0003'`)).rows;
    const mrId = legacyId(mrUuid);
    await api('POST', `/inventory/material-requisition/${mrId}/send-for-rfq`).catch((e) => out.push(`send for RFQ: ${e.message}`));
    const mr = await api('GET', `/inventory/material-requisition/${mrId}`);
    const suppliers = [await supplierId('Arham Papers'), await supplierId('Asian Papers')];
    const rfq = await api('POST', '/inventory/rfq', { materialRequisition: mrId, validUntil: day(6), suppliers: suppliers.map((supplier) => ({ supplier })),
      items: mr.items.map((l, i) => ({ itemType: l.itemType, item: l.item, itemName: l.itemName, quantity: l.quantity, unit: l.unit, mrItemIndex: i })).filter((l) => l.itemType === 'paper') });
    await api('POST', `/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' });
    const sent = await api('GET', `/inventory/rfq/${rfq._id}`);
    const rates = [14.5];
    await api('POST', `/inventory/rfq/${rfq._id}/quote`, { supplier: suppliers[0], validUntil: day(30), quoteReference: 'AP/Q/2611', paymentTerms: 'net_30', freightCharges: 1500,
      items: sent.items.map((it, i) => ({ rfqItemIndex: i, itemName: it.itemName, quotedQty: it.quantity, unit: it.unit, rate: rates[i] ?? 10, gstRate: it.itemType === 'paper' ? 12 : 18 })) });
    out.push(`${sent.rfqNumber}: sent to Arham Papers and Asian Papers; Arham Papers quoted`);
  } catch (e) {
    out.push(`stopped: ${e.message}`);
  }
}
if (phase === 'qr') {
  try {
    // A Quotation Review: MR-2026-0002 approved, its two boards to three paper suppliers, three quotes, sent for review
    const [{ id: mrUuid }] = (await owner.query(`select id from documents where doc_type = 'MR' and number = 'MR-2026-0002'`)).rows;
    const mrId = legacyId(mrUuid);
    await api('POST', `/inventory/material-requisition/${mrId}/approve`, { comment: 'Approved: December cartons' }).catch((e) => out.push(`approve: ${e.message}`));
    await api('POST', `/inventory/material-requisition/${mrId}/send-for-rfq`).catch((e) => out.push(`send for RFQ: ${e.message}`));
    const mr = await api('GET', `/inventory/material-requisition/${mrId}`);
    const names = ['Arham Papers', 'Asian Papers', 'Shree Gajanan Paper Corporation'];
    const suppliers = await Promise.all(names.map(supplierId));
    const rfq = await api('POST', '/inventory/rfq', { materialRequisition: mrId, validUntil: day(6), suppliers: suppliers.map((supplier) => ({ supplier })),
      items: mr.items.map((l, i) => ({ itemType: l.itemType, item: l.item, itemName: l.itemName, quantity: l.quantity, unit: l.unit, mrItemIndex: i })).filter((l) => l.itemType === 'paper') });
    await api('POST', `/inventory/rfq/${rfq._id}/send`, { sendVia: 'manual' });
    const sent = await api('GET', `/inventory/rfq/${rfq._id}`);
    const offers = [{ rates: [16.2, 15.8], freight: 2500, terms: 'net_30', ref: 'AP/Q/2614', lead: 5 }, { rates: [15.6, 16.1], freight: 4000, terms: 'net_45', ref: 'ASN/1187', lead: 8 }, { rates: [16.9, 16.4], freight: 0, terms: 'advance', ref: 'SGP-77', lead: 3 }];
    for (const [i, supplier] of suppliers.entries()) {
      const o = offers[i];
      await api('POST', `/inventory/rfq/${rfq._id}/quote`, { supplier, validUntil: day(30), quoteReference: o.ref, paymentTerms: o.terms, freightCharges: o.freight, leadTimeDays: o.lead,
        items: sent.items.map((it, k) => ({ rfqItemIndex: k, itemName: it.itemName, quotedQty: it.quantity, unit: it.unit, rate: o.rates[k] ?? 16, gstRate: 12 })) });
    }
    const review = await api('POST', `/inventory/rfq/${rfq._id}/send-for-review`, { note: 'Asian is cheapest on the 23.5 x 41.5 board; Arham delivers in 5 days with lower freight' });
    out.push(`${sent.rfqNumber}: 3 quotes; Quotation Review ${review?.csNumber ?? review?.quotationReview?.csNumber ?? '(made)'}`);
  } catch (e) {
    out.push(`stopped: ${e.message}`);
  }
}
if (phase === 'review') try {
  // 1. Waiting for review: board, inks and film for next month, with a comment
  const a = await mr('Board and inks for the December carton orders', [['PAPM00340', 4000], ['PAPM00344', 2500], ['INK00002', 25], ['INK00003', 25], ['FLM00002', 120]], 10);
  await api('POST', `/documents/${a.id}/comments`, { body: 'Please check the 350 GSM rate with Arham Papers before approving.' });
  out.push(`${a.number}: waiting for review (5 items, a comment)`);
  // 2. Approved, its items waiting to be sent for RFQ
  const b = await mr('CTP plates and gloss film for the pharma cartons', [['OTH00001', 40], ['FLM00002', 80], ['PAPM00348', 3000]], 7);
  await api('POST', `/inventory/material-requisition/${b.id}/approve`, { comment: 'Approved: needed before the pharma run on the 25th' });
  out.push(`${b.number}: approved, waiting to be sent for RFQ`);
  // 3. Waiting for review, urgent
  const c = await mr('Urgent: paper short for JC reprint', [['PAPM00349', 1500], ['INK00002', 10]], 3);
  out.push(`${c.number}: waiting for review`);
} catch (e) {
  out.push(`stopped: ${e.message}`);
}
console.log(out.join('\n'));
await app.close();
await owner.end();
process.exit(0);
