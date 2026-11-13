import { Doc, refId, text } from './core';
import type { Check, CheckCtx } from './reconcile';
import { FULLY_DISPATCHED } from './steps/receiving-stock';
import { presence } from './reconcile-checks';
import { finishedAtMove, FLOW, flowNumber, flowStatus, inconsistentChains } from './steps/order-flow';

/**
 * The order flow, the current app against the platform: every document there once (registry and its own table) with
 * its old number, its status as mapped (deleted and cancelled → cancelled, with a reason), its place in the flow
 * (booked_as, designed_as, planned_in, produced_as), and its key figures: an order's quantity and batches, a Job
 * Sheet's quantity and rows, a Job Card's sheets, wastage, paper cut and paper sheets. The chains moved with a
 * cancelled document above documents still open are listed for review (they are not differences).
 */

const same = (c: CheckCtx, what: string, a: unknown, b: unknown) => {
  const norm = (v: unknown) => (v === undefined ? null : v instanceof Date ? v.toISOString() : v);
  if (JSON.stringify(norm(a)) !== JSON.stringify(norm(b))) c.diff(what, a, b);
};
const n = (v: unknown) => (v === null || v === undefined || String(v).trim() === '' ? null : Number(v));

/** The registry rows and the type's own rows: each document once with its number and status */
const documentsOf = async (c: CheckCtx, coll: string, table: string) => {
  const t = FLOW[coll];
  const docs = c.src.all(coll);
  const reg = await presence(c, `${t.label} (registry)`, docs, 'documents', (d) => c.id(coll, d._id), `doc_type = '${t.docType}'`);
  const rows = await presence(c, t.label, docs, table, (d) => c.id(coll, d._id));
  const closed = new Set(coll === 'orderreceiveds' ? (await c.q<{ id: string }>(FULLY_DISPATCHED)).map((x) => x.id) : []);
  for (const d of docs) {
    const r = reg.get(c.id(coll, d._id));
    if (!r) continue;
    const at = `${t.label} ${flowNumber(c.move, coll, d) ?? d._id}`;
    same(c, `${at}: number`, flowNumber(c.move, coll, d), r.number);
    const s = flowStatus(coll, d);
    // An order dispatched in full is closed at the move (lead, 2026-11-01), as the platform's dispatch closes it
    // So is an open Job Card the factory has finished (owner 2026-11-05)
    const want = (coll === 'orderreceiveds' && s.status === 'complete' && closed.has(c.id(coll, d._id)) && 'closed') || (coll === 'jobcardgenerates' && finishedAtMove(c.move, d) && 'completed') || (s.status ?? s.problem);
    same(c, `${at}: status`, want, r.status);
    const own = rows.get(c.id(coll, d._id));
    if (own && s.status === 'cancelled' && !text(own.cancel_reason)) c.diff(`${at}: cancel reason`, s.cancelReason, own.cancel_reason);
  }
  return { docs, reg, rows };
};

/** The flow links into documents of a type: from → to with the relation */
const linksTo = async (c: CheckCtx, relation: string) => {
  const rows = await c.q<{ from_id: string; to_id: string }>('select from_id, to_id from document_links where relation = $1', [relation]);
  return (from: string, to: string) => rows.some((r) => r.from_id === from && r.to_id === to);
};

export const orderFlowChecks: Check[] = [
  {
    name: 'order flow: orders',
    run: async (c) => {
      const { docs, rows } = await documentsOf(c, 'orderreceiveds', 'orders_received');
      const batches = await c.q<{ id: string; order_id: string; name: string; quantity: number }>('select id, order_id, name, quantity from order_batches');
      let expectedBatches = 0;
      for (const o of docs) {
        const id = c.id('orderreceiveds', o._id);
        const r = rows.get(id);
        const want = (o.batches ?? []) as Doc[];
        expectedBatches += want.length;
        if (!r) continue;
        const at = `Order ${o.orderNo}`;
        same(c, `${at}: quantity`, n(o.totalQuantity), r.quantity);
        same(c, `${at}: client`, c.id('clients', refId(o.client)), r.client_id);
        same(c, `${at}: product`, c.id('products', refId(o.product)), r.product_id);
        same(c, `${at}: design number`, text(o.artWorkNumber), r.artwork_number);
        const got = batches.filter((x) => x.order_id === id);
        same(c, `${at}: batches`, want.map((x) => `${c.id('orderreceiveds.batches', x._id)} ${String(x.batchName).trim()} ${Number(x.qty)}`).sort(), got.map((x) => `${x.id} ${x.name} ${x.quantity}`).sort());
        if (got.length) same(c, `${at}: batches add up to the quantity`, r.quantity, got.reduce((t, x) => t + x.quantity, 0));
        c.compared(want.length);
      }
      if (batches.length !== expectedBatches) c.diff('Order batches: count', expectedBatches, batches.length);
    },
  },
  {
    name: 'order flow: SOBs',
    run: async (c) => {
      const { docs, rows } = await documentsOf(c, 'salesorderbookings', 'sales_order_bookings');
      const booked = await linksTo(c, 'booked_as');
      for (const s of docs) {
        const id = c.id('salesorderbookings', s._id);
        const r = rows.get(id);
        if (!r) continue;
        const order = c.id('orderreceiveds', refId(s.orderReceivedId));
        same(c, `SOB ${s.sobNo}: order`, order, r.order_id);
        if (!booked(order, id)) c.diff(`SOB ${s.sobNo}: flow`, 'order → SOB (booked_as)', 'missing');
      }
    },
  },
  {
    name: 'order flow: ArtWorks',
    run: async (c) => {
      const { docs, rows } = await documentsOf(c, 'artworks', 'artworks');
      const designed = await linksTo(c, 'designed_as');
      for (const a of docs) {
        const id = c.id('artworks', a._id);
        const r = rows.get(id);
        if (!r) continue;
        const sob = c.id('salesorderbookings', refId(a.salesOrderBookingId));
        same(c, `ArtWork ${a.artWorkNo}: SOB`, sob, r.sob_id);
        if (!designed(sob, id)) c.diff(`ArtWork ${a.artWorkNo}: flow`, 'SOB → ArtWork (designed_as)', 'missing');
      }
    },
  },
  {
    name: 'order flow: Job Sheets',
    run: async (c) => {
      const { docs, rows } = await documentsOf(c, 'jobsheetpreparations', 'job_sheets');
      const lines = await c.q<{ id: string; sheet_id: string; artwork_id: string; ups: number; production_qty: number }>('select id, sheet_id, artwork_id, ups, production_qty from job_sheet_rows');
      const lineBatches = await c.q<{ row_id: string; production_qty: number }>('select row_id, production_qty from job_sheet_batches');
      const planned = await linksTo(c, 'planned_in');
      let expectedRows = 0;
      for (const s of docs) {
        const id = c.id('jobsheetpreparations', s._id);
        const r = rows.get(id);
        const want = (s.artWorkDetails ?? []) as Doc[];
        expectedRows += want.length;
        if (!r) continue;
        const at = `Job Sheet ${s.jobCardNo}`;
        same(c, `${at}: job sheet quantity`, n(s.jobSheetQuantity) ?? 0, r.sheet_quantity);
        const got = lines.filter((x) => x.sheet_id === id);
        same(c, `${at}: rows`, want.length, got.length);
        for (const w of want) {
          c.compared();
          const g = got.find((x) => x.artwork_id === c.id('artworks', refId(w.artWorkId)));
          if (!g) { c.diff(`${at}: row of ArtWork ${w.artWorkNo ?? w.artWorkId}`, 'present', 'missing'); continue; }
          const wb = ((w.artWorkBatches ?? []) as Doc[]).filter((x) => Number(x.productionQty) > 0);
          same(c, `${at}, ${w.sobNo}: production`, wb.length ? wb.reduce((t, x) => t + Number(x.productionQty), 0) : n(w.productionQty), g.production_qty);
          same(c, `${at}, ${w.sobNo}: UPS`, wb.length ? wb.reduce((t, x) => t + Number(x.ups), 0) : n(w.ups), g.ups);
          if (wb.length) same(c, `${at}, ${w.sobNo}: batch production`, wb.map((x) => Number(x.productionQty)).sort(), lineBatches.filter((x) => x.row_id === g.id).map((x) => x.production_qty).sort());
          if (!planned(g.artwork_id, id)) c.diff(`${at}: flow`, 'ArtWork → Job Sheet (planned_in)', 'missing');
        }
      }
      if (lines.length !== expectedRows) c.diff('Job Sheet rows: count', expectedRows, lines.length);
    },
  },
  {
    name: 'order flow: Job Cards',
    run: async (c) => {
      const { docs, rows } = await documentsOf(c, 'jobcardgenerates', 'job_cards');
      const produced = await linksTo(c, 'produced_as');
      // Each card's rows (job_card_rows)
      const rowCount = new Map((await c.q<{ card_id: string; n: number }>('select card_id, count(*)::int as n from job_card_rows group by card_id')).map((x) => [x.card_id, x.n]));
      for (const card of docs) {
        const id = c.id('jobcardgenerates', card._id);
        const r = rows.get(id);
        if (!r) continue;
        const at = `Job Card ${flowNumber(c.move, 'jobcardgenerates', card)}`;
        const sheet = c.id('jobsheetpreparations', refId(card.jobCardNo));
        same(c, `${at}: Job Sheet`, sheet, r.sheet_id);
        same(c, `${at}: sheet quantity`, n(card.jobSheetQuantity), r.sheet_quantity);
        same(c, `${at}: wastage`, n(card.wastage) ?? 0, r.wastage);
        same(c, `${at}: paper cut`, n(card.paperCut) ?? 1, r.paper_cut);
        same(c, `${at}: paper sheets`, n(card.paperSheetQty) ?? n(card.totalSheet), r.paper_sheets);
        same(c, `${at}: rows`, (card.artWorkDetails ?? []).length, rowCount.get(id) ?? 0);
        if (!produced(sheet, id)) c.diff(`${at}: flow`, 'Job Sheet → Job Card (produced_as)', 'missing');
      }
    },
  },
  {
    name: 'order flow: numbers once',
    run: async (c) => {
      const twice = await c.q<{ doc_type: string; number: string; n: string }>(
        `select doc_type, number, count(*) as n from documents where doc_type in ('OR', 'SOB', 'AW', 'JS', 'JC') and number is not null group by doc_type, number having count(*) > 1`);
      c.compared();
      for (const t of twice) c.diff(`${t.doc_type} ${t.number}`, 'once', `${t.n} times`);
    },
  },
  {
    name: 'order flow: inconsistent chains (review after the move)',
    run: async (c) => {
      // Moved as they were, with their exact statuses (the status checks above compare them); listed for the owner
      for (const line of inconsistentChains(c.move)) {
        c.compared();
        c.note?.(line);
      }
    },
  },
];
