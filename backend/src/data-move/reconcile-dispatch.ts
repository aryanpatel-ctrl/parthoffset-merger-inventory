import { Doc, num, refId, text } from './core';
import type { Check, CheckCtx } from './reconcile';
import { presence } from './reconcile-checks';
import { batchOfLine, clientOfDispatch, DISPATCHED_AS, dispatchStatusOf, DSP, NO_BATCH, sobOfLine } from './steps/dispatch';

const same = (c: CheckCtx, what: string, a: unknown, b: unknown) => {
  const norm = (v: unknown) => (v === undefined ? null : v instanceof Date ? v.toISOString() : v);
  if (JSON.stringify(norm(a)) !== JSON.stringify(norm(b))) c.diff(what, a, b);
};

/**
 * Dispatches and shipping labels: every challan once (none more), with its own DSP number once, its status as mapped
 * (deleted: cancelled), its client, boxes and weight; its lines (the ones with pieces) per dispatch; the pieces that
 * went per order and per batch (dispatches not cancelled) the same on both sides; the flow order → dispatch. Every
 * shipping label once, with its status, quantity, shippers, NOS × Bundle and receiver.
 */
export const dispatchChecks: Check[] = [
  {
    name: 'dispatches',
    run: async (c) => {
      const src = c.src.all('dispatches');
      const rows = await presence(c, 'Dispatch', src, 'dispatches', (d) => c.id('dispatches', d._id));
      const docs = await c.q('select id, number, status from documents where doc_type = $1', [DSP]);
      const docById = new Map(docs.map((r) => [r.id, r]));
      if (docs.length !== src.length) c.diff('Dispatches: documents registered', src.length, docs.length);
      const numbers = new Map<string, number>();
      for (const r of docs) numbers.set(String(r.number), (numbers.get(String(r.number)) ?? 0) + 1);
      for (const [n, k] of numbers) if (k > 1 || n === 'null') c.diff(`Dispatch number ${n}`, 'once', k);
      const lineRows = await c.q('select dispatch_id, order_id, batch_id, quantity from dispatch_lines');
      const links = new Set((await c.q('select from_id, to_id from document_links where relation = $1', [DISPATCHED_AS])).map((l) => `${l.from_id}|${l.to_id}`));
      // Pieces that went, per order and batch: the current app's (not deleted) and the platform's (not cancelled)
      const went = new Map<string, number>();
      for (const d of src) {
        const id = c.id('dispatches', d._id);
        const r = rows.get(id);
        const doc = docById.get(id);
        const at = `Dispatch challan ${d.challanNo} (${d._id})`;
        if (!r || !doc) { if (r) c.diff(`${at}: registered`, 'yes', 'no'); continue; }
        const status = dispatchStatusOf(c.move, d, at);
        same(c, `${at}: status as mapped`, status, doc.status);
        same(c, `${at}: challan`, String(d.challanNo).trim(), r.challan_no);
        same(c, `${at}: boxes, gross weight`, [Number(d.boxesCount ?? 0), Number(d.grossWeight ?? 0)], [r.boxes_count, Number(r.gross_weight)]);
        if (status === 'cancelled' && !text(r.cancel_reason)) c.diff(`${at}: cancel reason`, 'given', null);
        const withPieces = (d.lines ?? []).filter((l: Doc) => num(l.dispatchQty) > 0);
        const noProduced = withPieces.filter((l: Doc) => l.produced === null || l.produced === undefined || l.produced === '').length;
        if (noProduced) c.note?.(`${doc.number} (challan ${d.challanNo}): ${noProduced} line${noProduced === 1 ? '' : 's'} saved without a produced figure, kept as 0`);
        const mine = lineRows.filter((l) => l.dispatch_id === id);
        const orderIds = new Set<string>();
        const clients = new Set<string>();
        // The lines the platform should have: an order (and batch) once, however often the challan names it
        const positions = new Set<string>();
        for (const [i, l] of ((d.lines ?? []) as Doc[]).entries()) {
          const sob = sobOfLine(c.move, l.sobNo, `${at} line ${i + 1}`);
          const order = sob ? c.src.byId('orderreceiveds', sob.orderReceivedId) : undefined;
          if (!order) { if (num(l.dispatchQty) > 0) positions.add(`line ${i}`); continue; }
          orderIds.add(c.id('orderreceiveds', order._id));
          if (refId(order.client)) clients.add(String(refId(order.client)));
          if (!(num(l.dispatchQty) > 0)) continue;
          const batchNo = text(l.batchNo);
          const batch = batchNo && !NO_BATCH.test(batchNo) ? batchOfLine(c.move, order, batchNo) : null;
          const k = `${c.id('orderreceiveds', order._id)}|${batch?.id ?? ''}`;
          positions.add(k);
          if (status !== 'dispatched') continue;
          went.set(k, (went.get(k) ?? 0) + num(l.dispatchQty));
        }
        same(c, `${at}: lines with pieces`, positions.size, mine.length);
        const client = clientOfDispatch(c.move, d, [...clients]);
        if (client) same(c, `${at}: client`, c.id('clients', client), r.client_id);
        for (const o of orderIds) if (!links.has(`${o}|${id}`)) c.diff(`${at}: flow order → dispatch`, DISPATCHED_AS, 'missing');
      }
      const target = await c.q(`select l.order_id, l.batch_id, sum(l.quantity)::int as qty from dispatch_lines l join documents d on d.id = l.dispatch_id
        where d.status <> 'cancelled' group by l.order_id, l.batch_id`);
      const got = new Map(target.map((t) => [`${t.order_id}|${t.batch_id ?? ''}`, t.qty]));
      for (const k of new Set([...went.keys(), ...got.keys()])) {
        c.compared();
        same(c, `Pieces dispatched, order|batch ${k}`, went.get(k) ?? 0, got.get(k) ?? 0);
      }
    },
  },
  {
    name: 'shipping labels',
    run: async (c) => {
      const src = c.src.all('shippinglabels');
      const rows = await presence(c, 'Shipping label', src, 'shipping_labels', (d) => c.id('shippinglabels', d._id));
      for (const d of src) {
        const r = rows.get(c.id('shippinglabels', d._id));
        if (!r) continue;
        const at = `Shipping label ${d._id}`;
        same(c, `${at}: status`, Number(d.status ?? 1), r.status);
        same(c, `${at}: quantity, shippers`, [Number(String(d.quantity ?? '').replace(/[,\s]/g, '')), Number(d.totalBoxes)], [r.quantity, r.total_boxes]);
        same(c, `${at}: NOS x Bundle`, [d.nos ?? null, d.bundle ?? null], [r.nos, r.bundle]);
        same(c, `${at}: receiver, product`, [text(d.companyName), text(d.productName)], [r.company_name, r.product_name]);
      }
    },
  },
];
