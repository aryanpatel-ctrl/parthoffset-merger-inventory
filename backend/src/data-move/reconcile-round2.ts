import { Doc, num, round, text } from './core';
import { isDeleted } from './context';
import { costPerHourOf, minutesOf, speedOf } from '../modules/masters/domain/production-masters';
import type { Check, CheckCtx } from './reconcile';
import { deletedDraft } from './steps/inventory';
import { adjustmentThreshold, AUDIT_MODELS, GATE_STATUS, ISSUE_STATUS, TRANSFER_STATUS } from './steps/receiving-stock';

/**
 * Round 2's checks (the platform's S3 / S5a / S5b documents): gate entries, stock transfers, material issue slips
 * with their returns, PO versions, deletion flags and amendments, the Job Card's stock check, Set-to-0 closures, the
 * machines' extra details, and the settings carried. Counts, numbers, statuses, quantities.
 */
const f = (l: Doc) => (Number(l.conversionFactor) > 0 ? Number(l.conversionFactor) : 1);
const close = (a: number, b: number, d = 3) => Math.abs(round(a, d) - round(b, d)) < 10 ** -d / 2 + 1e-9;

/** Every document of a type once, with its number and its status as mapped */
const documentsOf = async (c: CheckCtx, docType: string, coll: string, numberField: string, statusOf: (d: Doc) => string) => {
  const rows = new Map((await c.q<{ id: string; number: string; status: string }>(`select id, number, status from documents where doc_type = $1`, [docType])).map((r) => [r.id, r]));
  const docs = c.src.all(coll);
  if (rows.size !== docs.length) c.diff(`${docType}: documents`, docs.length, rows.size);
  for (const d of docs) {
    c.compared();
    const r = rows.get(c.id(coll, d._id));
    const what = `${docType} ${d[numberField]} (${d._id})`;
    if (!r) { c.diff(what, 'present', 'missing'); continue; }
    if (r.number !== d[numberField]) c.diff(`${what}: number`, d[numberField], r.number);
    if (r.status !== statusOf(d)) c.diff(`${what}: status`, statusOf(d), r.status);
  }
};
const status = (map: Record<string, string>, field: string) => (d: Doc) => (deletedDraft(d, field) ? 'draft' : isDeleted(d) ? 'cancelled' : map[d[field]]);

export const round2Checks: Check[] = [
  {
    name: "history: the current app's audit log of every moved record, with its old values",
    run: async (c) => {
      const got = new Set((await c.q(`select id from change_log where reason like 'The current app''s audit log%'`)).map((r) => r.id));
      const want = c.src.all('auditlogs').filter((log) => {
        const model = AUDIT_MODELS[String(log.moduleName)];
        return model && log.documentId && c.src.byId(model[0], log.documentId) && ['CREATE', 'UPDATE', 'DELETE', 'CANCEL'].includes(String(log.action));
      });
      for (const log of want) { c.compared(); if (!got.has(c.id('auditlogs', log._id))) c.diff(`Audit log ${log._id} (${log.action} ${log.moduleName})`, 'carried', 'missing'); }
      if (got.size !== want.length) c.diff('audit log entries carried', want.length, got.size);
    },
  },
  {
    name: 'process steps: repeat die drawings and their references',
    run: async (c) => {
      // A repeat names the earlier job its die is from (its reference): moved as a repeat with it; one naming none as auto
      const rows = new Map((await c.q(`select id, details->>'drawingType' as type, details->>'reference' as reference from process_steps where kind = 'die_drawing'`)).map((r) => [r.id, r]));
      for (const d of c.src.all('diedrawings').filter((x) => String(x.mode ?? '').trim().toLowerCase() === 'repeat')) {
        const r = rows.get(c.id('diedrawings', d._id));
        if (!r) continue;
        c.compared();
        const reference = String(d.reference ?? '').trim() || null;
        const want = reference ? 'repeat' : 'auto';
        if (r.type !== want) c.diff(`Die drawing ${d._id}: its type`, want, r.type);
        if ((r.reference ?? null) !== reference) c.diff(`Die drawing ${d._id}: its reference`, reference, r.reference);
        if (!reference) c.note?.(`Die drawing ${d._id}: a repeat in the current app that names no earlier job: moved as auto`);
      }
    },
  },
  {
    name: 'gate entries: numbers, statuses, the GRN that took them, challan quantities',
    run: async (c) => {
      await documentsOf(c, 'GATE', 'gateentries', 'gateEntryNumber', (d) => (isDeleted(d) ? 'cancelled' : GATE_STATUS[d.entryStatus]));
      const rows = new Map((await c.q('select g.id, g.grn_id, (select coalesce(sum(challan_quantity), 0) from gate_entry_lines l where l.gate_entry_id = g.id) as qty from gate_entries g')).map((r) => [r.id, r]));
      for (const ge of c.src.all('gateentries')) {
        c.compared();
        const r = rows.get(c.id('gateentries', ge._id));
        if (!r) continue;
        const want = ge.grn && c.src.byId('grns', ge.grn) ? c.id('grns', ge.grn) : null;
        if ((r.grn_id ?? null) !== want) c.diff(`Gate entry ${ge.gateEntryNumber}: its GRN`, want, r.grn_id);
        const qty = (ge.items ?? []).reduce((t: number, l: Doc) => t + num(l.challanQty), 0);
        if (!close(qty, num(r.qty))) c.diff(`Gate entry ${ge.gateEntryNumber}: challan quantity`, qty, num(r.qty));
      }
    },
  },
  {
    name: 'stock transfers: numbers, statuses, quantities',
    run: async (c) => {
      await documentsOf(c, 'TRF', 'stocktransfers', 'transferNumber', status(TRANSFER_STATUS, 'transferStatus'));
      const rows = new Map((await c.q('select t.id, t.purpose, (select coalesce(sum(quantity), 0) from stock_transfer_lines l where l.transfer_id = t.id) as qty from stock_transfers t')).map((r) => [r.id, r]));
      for (const t of c.src.all('stocktransfers')) {
        c.compared();
        const r = rows.get(c.id('stocktransfers', t._id));
        if (!r) continue;
        if (r.purpose !== t.purpose) c.diff(`Transfer ${t.transferNumber}: purpose`, t.purpose, r.purpose);
        const qty = (t.items ?? []).reduce((s: number, l: Doc) => s + num(l.quantity) * f(l), 0);
        if (!close(qty, num(r.qty))) c.diff(`Transfer ${t.transferNumber}: quantity (stock units)`, qty, num(r.qty));
      }
    },
  },
  {
    name: 'material issue slips: numbers, statuses, issued, lots and returns',
    run: async (c) => {
      await documentsOf(c, 'MI', 'materialissues', 'issueNumber', status(ISSUE_STATUS, 'issueStatus'));
      const lines = new Map((await c.q(`select l.id, l.quantity, (select coalesce(sum(quantity), 0) from material_issue_lots x where x.line_id = l.id) as lots,
        (select coalesce(sum(quantity), 0) from material_issue_returns r where r.line_id = l.id and r.cancelled_at is null) as returned from material_issue_lines l`)).map((r) => [r.id, r]));
      for (const mi of c.src.all('materialissues')) (mi.items ?? []).forEach((l: Doc, i: number) => {
        const r = lines.get(c.id('materialissues.items', l._id ?? `${mi._id}:${i}`));
        if (!r) return;
        c.compared();
        const what = `Issue ${mi.issueNumber} line ${i + 1}`;
        const asked = (num(l.issuedQty) > 0 ? num(l.issuedQty) : num(l.requestedQty)) * f(l);
        if (!close(asked, num(r.quantity))) c.diff(`${what}: quantity`, asked, num(r.quantity));
        const returned = (mi.returns ?? []).filter((x: Doc) => num(x.itemIndex) === i).reduce((t: number, x: Doc) => t + num(x.returnedQty) * f(l), 0);
        if (!close(returned, num(r.returned))) c.diff(`${what}: returned`, returned, num(r.returned));
        if (['issued', 'partially_returned', 'returned'].includes(mi.issueStatus) && !close(num(l.issuedQty) * f(l), num(r.lots))) c.diff(`${what}: issued from its lots`, num(l.issuedQty) * f(l), num(r.lots));
      });
    },
  },
  {
    name: 'POs: versions sent, deletion flags; MRs: deletion flags; amendments in the flow',
    run: async (c) => {
      const versions = new Map((await c.q('select po_id, count(*) as n from po_versions group by 1')).map((r) => [r.po_id, Number(r.n)]));
      for (const po of c.src.all('purchaseorders')) {
        c.compared();
        const sent = !deletedDraft(po, 'poStatus') && !['draft', 'pending_approval', 'approved'].includes(String(po.poStatus)) && !(isDeleted(po) && !po.poNumber);
        const want = sent ? new Set([...(po.revisions ?? []).map((v: Doc) => num(v.revision)), num(po.revision)]).size : 0;
        const got = versions.get(c.id('purchaseorders', po._id)) ?? 0;
        if (want !== got) c.diff(`PO ${po.poNumber ?? po._id}: versions sent`, want, got);
      }
      for (const [coll, table, field] of [['materialrequisitions', 'material_requisitions', 'mrStatus'], ['purchaseorders', 'purchase_orders', 'poStatus']] as const) {
        const flagged = new Set((await c.q(`select id from ${table} where deleted_at is not null`)).map((r) => r.id));
        for (const d of c.src.all(coll)) {
          c.compared();
          if (deletedDraft(d, field) !== flagged.has(c.id(coll, d._id))) c.diff(`${coll} ${d._id}: deleted (a draft deleted in the current app)`, deletedDraft(d, field), flagged.has(c.id(coll, d._id)));
        }
      }
      const links = new Set((await c.q(`select from_id, to_id from document_links where relation = 'amended_as'`)).map((r) => `${r.from_id}|${r.to_id}`));
      for (const coll of ['materialrequisitions', 'purchaseorders', 'grns', 'materialissues']) for (const d of c.src.all(coll).filter((x) => x.amendedFrom)) {
        c.compared();
        if (!links.has(`${c.id(coll, d.amendedFrom)}|${c.id(coll, d._id)}`)) c.diff(`${coll} ${d._id}: amends ${d.amendedFrom}`, 'amended_as', 'no link');
      }
    },
  },
  {
    name: 'Job Sheets: pending quantities set to 0',
    run: async (c) => {
      const closures = await c.q('select sheet_id, pending_qty from job_sheet_pending_closures');
      for (const sheet of c.src.all('jobsheetpreparations')) {
        const want = ((sheet.artWorkDetails ?? []) as Doc[]).flatMap((r) => [r, ...((r.artWorkBatches ?? []) as Doc[])]).filter((x) => x.pendingQtyManuallyClosed === true || x.setToZeroAt);
        const got = closures.filter((x) => x.sheet_id === c.id('jobsheetpreparations', sheet._id));
        c.compared();
        if (want.length !== got.length) c.diff(`Job Sheet ${sheet.jobCardNo ?? sheet._id}: pending closures`, want.length, got.length);
        const sum = (xs: number[]) => xs.reduce((t, x) => t + x, 0);
        if (!close(sum(want.map((x) => num(x.setToZeroPreviousPendingQty))), sum(got.map((x) => num(x.pending_qty))))) c.diff(`Job Sheet ${sheet.jobCardNo ?? sheet._id}: pending quantity closed`, sum(want.map((x) => num(x.setToZeroPreviousPendingQty))), sum(got.map((x) => num(x.pending_qty))));
      }
    },
  },
  {
    name: 'machines: plant, figures and extra details; settings: receiving and the adjustment approval threshold',
    run: async (c) => {
      const rows = await c.q('select id, plant_id, speed_per_hour, make_ready_minutes, cost_per_hour, extra_details from machines');
      const machines = new Map(rows.map((r) => [r.id, r]));
      // Every machine in the one plant of the move (owner 2026-11-02: the main plant)
      const plantsUsed = new Set(rows.map((r) => r.plant_id));
      c.compared();
      if (plantsUsed.size > 1) c.diff('Machines: one plant', 1, plantsUsed.size);
      // A figure that reads as a number is in its column (owner 2026-11-02), else kept as typed in the extra details
      const FIGURES: [string, string, string, (v: string) => number | null][] = [['machineSpeed', 'speed', 'speed_per_hour', speedOf],
        ['makeReadyTime', 'make-ready time', 'make_ready_minutes', (v) => minutesOf(v, 'The make-ready time')], ['costPerHour', 'cost per hour', 'cost_per_hour', costPerHourOf]];
      const read = (fn: (v: string) => number | null, v: string) => { try { return fn(v); } catch { return undefined; } };
      for (const x of c.src.all('machines')) {
        const r = machines.get(c.id('machines', x._id));
        if (!r) continue;
        c.compared();
        const extra = (r.extra_details ?? {}) as Record<string, unknown>;
        for (const [field, label, column, fn] of FIGURES) {
          const v = text(x[field]);
          if (!v) continue;
          const want = read(fn, v);
          if (want === undefined) { if (extra[label] !== v) c.diff(`Machine ${x.machineName}: ${label} (kept as typed)`, v, extra[label] ?? null); }
          else if (Number(r[column]) !== want) c.diff(`Machine ${x.machineName}: ${label}`, want, r[column] === null ? null : Number(r[column]));
        }
      }
      const settings = new Map((await c.q('select key, value from settings where company_id is null and plant_id is null')).map((r) => [r.key, r.value]));
      const s = (key: string) => c.src.all('inventorysettings').find((x) => x.settingKey === key && x.status !== 2)?.settingValue;
      for (const [from, to] of [['over_receipt_tolerance_percent', 'receiving.over_receipt_percent'], ['require_batch_number', 'receiving.batch_required']]) {
        const v = s(from);
        if (v === undefined || v === null || v === '') continue;
        c.compared();
        const want = to.endsWith('batch_required') ? v === true || v === 'true' : Number(v);
        if (settings.get(to) !== want) c.diff(`Setting ${to} (the current app's ${from})`, want, settings.get(to) ?? null);
      }
      c.compared();
      const rules = await c.q(`select min_amount, max_amount, steps from approval_rules where doc_type = 'ADJ' order by min_amount nulls first`);
      const t = adjustmentThreshold(c.move);
      if (rules.length !== 2 || num(rules[0].max_amount) !== round(t + 0.01, 2) || (rules[1].steps as unknown[]).length !== 1) c.diff('Stock adjustment approval rule', `approval above ₹${t}`, rules);
    },
  },
];
