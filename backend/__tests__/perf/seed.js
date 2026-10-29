/**
 * PERF benchmark (opt-in, PERF=1): factory-volume data in the in-memory database. Each template chain from
 * templates.js (made through the real API) is cloned N times straight into the collections (native insertMany):
 *   - every ObjectId that is an _id inside the chain gets a new id per clone (also inside strings, e.g. idempotency keys)
 *   - document numbers (MR-2026-0001, TXN-2026-00001, ...), batch and challan numbers made unique per clone
 *   - the template papers / suppliers swapped for random bulk papers / suppliers (ids and names)
 *   - every date shifted back by the clone's age (open work: last 45 days; finished chains: over 2 years)
 * Stock rows and their ledger rows are cloned together, so stock = ledger holds for the clones too.
 * Not a test file. Never touches any real database (the in-memory replica set only).
 */
const mongoose = require('mongoose');
const T = require('./templates');
const Supplier = require('../../modules/master/models/supplier.model');
const Paper = require('../../modules/master/models/paper.model');

const { ObjectId } = mongoose.Types;
// Collections a chain writes that are not cloned (per-item locks, number counters, settings toggled by templates)
const SKIP = new Set(['counters', 'inventorylocks', 'inventorysettings', 'outboxevents', 'whatsappmessages', 'rfqvendorlinks', 'posupplierlinks']);

const allIds = async () => {
  const out = {};
  for (const c of await mongoose.connection.db.collections()) { // eslint-disable-line no-restricted-syntax
    // eslint-disable-next-line no-await-in-loop
    out[c.collectionName] = new Set((await c.find({}, { projection: { _id: 1 } }).toArray()).map((d) => String(d._id)));
  }
  return out;
};

/** Runs every template chain once; returns [{ name, clones, docs: { collection: [doc] } }] */
const makeTemplates = async () => {
  const out = [];
  for (const t of T.TEMPLATES) { // eslint-disable-line no-restricted-syntax
    const before = await allIds(); // eslint-disable-line no-await-in-loop
    await t.run(); // eslint-disable-line no-await-in-loop
    const docs = {};
    for (const c of await mongoose.connection.db.collections()) { // eslint-disable-line no-restricted-syntax, no-await-in-loop
      if (SKIP.has(c.collectionName)) continue; // eslint-disable-line no-continue
      const seen = before[c.collectionName] || new Set();
      const fresh = (await c.find({}).toArray()).filter((d) => !seen.has(String(d._id))); // eslint-disable-line no-await-in-loop
      if (fresh.length) docs[c.collectionName] = fresh;
    }
    out.push({ name: t.name, clones: t.clones, docs });
  }
  return out;
};

const collectIds = (v, set) => {
  if (v instanceof ObjectId || v instanceof Date || v === null || typeof v !== 'object') return;
  if (Array.isArray(v)) { v.forEach((x) => collectIds(x, set)); return; }
  if (v._id instanceof ObjectId) set.add(String(v._id));
  Object.values(v).forEach((x) => collectIds(x, set));
};

const rand = (n) => Math.floor(Math.random() * n);
const pickDistinct = (arr, k) => {
  const picked = new Set();
  while (picked.size < k) picked.add(rand(arr.length));
  return [...picked].map((i) => arr[i]);
};

/**
 * Bulk masters + clones. scale multiplies every template's clone count (1 = the target mix).
 * Returns { counts, maxNumber }.
 */
const seed = async ({ scale = 1, log = () => {} } = {}) => {
  const { ctx } = T;
  // ~300 suppliers, ~2,000 papers
  const sbase = { gstRegistrationType: 'unregistered', state: 'Gujarat', status: 1, itemTypes: ['paper', 'other'] };
  const suppliers = await Supplier.insertMany(Array.from({ length: 300 }, (_, i) => ({ ...sbase, supplierName: `Supplier ${String(i + 1).padStart(3, '0')} Paper Mart` })));
  const mills = ['JK', 'ITC', 'BILT', 'Century', 'TNPL', 'Emami'];
  const papers = await Paper.insertMany(Array.from({ length: 2000 }, (_, i) => ({
    quality: `Maplitho Q${String(i + 1).padStart(4, '0')}`, gsm: [58, 70, 80, 90, 100, 130, 170, 210, 250, 300, 350][i % 11], mill: mills[i % mills.length],
    sizeWidth: String(18 + (i % 10)), sizeLength: String(23 + (i % 14)), stockUom: 'Sheets', purchaseUoms: [{ uom: 'Sheets', conversionFactor: 1 }], hsnCode: '4802', status: 1,
  })));
  const paperNames = papers.map((p) => T.paperName(p));

  const templates = await makeTemplates();
  log(`templates: ${templates.map((t) => `${t.name}=${Object.entries(t.docs).map(([k, v]) => `${k}:${v.length}`).join(',')}`).join(' | ')}`);

  const tplSup = ctx.suppliers.map((s) => String(s._id));
  const tplPap = ctx.papers.map((p) => String(p._id));
  const tplSupName = ctx.suppliers.map((s) => s.supplierName);
  const tplPapName = ctx.papers.map((p) => T.paperName(p));
  const tplPapQuality = ctx.papers.map((p) => p.quality);

  let num = 1000; // every cloned document number counts from here (counters are moved past the end)
  const OPEN = new Set(['mrDraft', 'mrSubmitted', 'mrApproved', 'mrSentForRfq', 'rfqSent', 'rfqQuoted', 'csPending', 'csSelected', 'csDraftPo', 'csPoSent']);
  const buffers = {};
  const flush = async (force = false) => {
    for (const [coll, docs] of Object.entries(buffers)) { // eslint-disable-line no-restricted-syntax
      if (docs.length && (force || docs.length >= 2000)) {
        await mongoose.connection.db.collection(coll).insertMany(docs.splice(0), { ordered: false }); // eslint-disable-line no-await-in-loop
      }
    }
  };

  for (const t of templates) { // eslint-disable-line no-restricted-syntax
    const ids = new Set();
    Object.values(t.docs).forEach((docs) => docs.forEach((d) => collectIds(d, ids)));
    const n = Math.round(t.clones * scale);
    for (let k = 0; k < n; k += 1) {
      const idMap = new Map([...ids].map((id) => [id, new ObjectId()]));
      const sup = pickDistinct(suppliers, tplSup.length);
      const pap = pickDistinct(papers, tplPap.length);
      tplSup.forEach((id, i) => idMap.set(id, sup[i]._id));
      tplPap.forEach((id, i) => idMap.set(id, pap[i]._id));
      const papIdx = pap.map((p) => papers.indexOf(p));
      const ageDays = OPEN.has(t.name) ? rand(45) : 30 + rand(700);
      const shift = ageDays * 864e5 + rand(864e5);
      const numMap = new Map();
      const swapStr = (s) => s
        .replace(/[0-9a-f]{24}/g, (m) => (idMap.has(m) ? String(idMap.get(m)) : m))
        .replace(/\b([A-Z]{2,4})-(\d{4})-(\d{4,5})\b/g, (m, p, y, d) => {
          if (!numMap.has(m)) { num += 1; numMap.set(m, `${p}-${y}-${String(num).padStart(d.length, '0')}`); }
          return numMap.get(m);
        })
        .replace(/TPL(B|CH)(\d+)X/g, (m, p, d) => `${p === 'B' ? 'B' : 'CH'}${k}${t.name.slice(0, 3)}${d}`)
        .replace(/TPLQ(\d) - \d+ GSM - TPLMILL/g, (m, d) => paperNames[papIdx[tplPapName.findIndex((x) => x.startsWith(`TPLQ${d} `))]])
        .replace(/TPLQ(\d)/g, (m, d) => pap[tplPapQuality.indexOf(`TPLQ${d}`)].quality)
        .replace(/TPLSUP(\d) Mills/g, (m, d) => sup[tplSupName.indexOf(`TPLSUP${d} Mills`)].supplierName);
      const clone = (v) => {
        if (v instanceof ObjectId) { const s = String(v); return idMap.has(s) ? idMap.get(s) : v; }
        if (v instanceof Date) return new Date(v.getTime() - shift);
        if (typeof v === 'string') return v.includes('TPL') || /[0-9a-f]{24}|-\d{4}-\d{4}/.test(v) ? swapStr(v) : v;
        if (Array.isArray(v)) return v.map(clone);
        if (v && typeof v === 'object' && !(v instanceof Buffer) && v._bsontype === undefined) {
          const o = {};
          Object.keys(v).forEach((key) => { o[key] = clone(v[key]); });
          return o;
        }
        return v;
      };
      Object.entries(t.docs).forEach(([coll, docs]) => {
        buffers[coll] = buffers[coll] || [];
        docs.forEach((d) => {
          const c = clone(d);
          // The factory flow is Job Card first: most MRs come from a Job Card (they hold stock in allocate()).
          // The templates are advance-purchase MRs (no Job Card needed in the test DB); 70% of clones become
          // Job Card MRs with a Job Card id (no Job Card document: its populate comes back empty).
          if (coll === 'materialrequisitions' && Math.random() < 0.7) { c.origin = 'job_card'; c.jobCard = new ObjectId(); delete c.purpose; }
          buffers[coll].push(c);
        });
      });
      if (k % 50 === 0) await flush(); // eslint-disable-line no-await-in-loop
    }
  }
  await flush(true);
  // Number counters past every cloned number, so new documents never collide
  await mongoose.connection.db.collection('counters').updateMany({}, { $max: { seq: num + 10 } });
  const counts = {};
  for (const c of await mongoose.connection.db.collections()) counts[c.collectionName] = await c.estimatedDocumentCount(); // eslint-disable-line no-restricted-syntax, no-await-in-loop
  return { counts, suppliers, papers, templates };
};

module.exports = { seed };
