import { sql } from 'drizzle-orm';
import { approvalRules, changeLog, gateEntries, gateEntryLines, materialIssueLines, materialIssueLots, materialIssueReturns, materialIssues, reasons, settings, stockTransferLines, stockTransfers } from '../../db/schema';
import { BATCH_REQUIRED, OVER_RECEIPT_PERCENT } from '../../modules/receiving/grn.service';
import { Doc, dateOf, dec, localDay, num, optNum, text } from '../core';
import { isDeleted, Move, Step } from '../context';
import { itemOf, stockQty, unitName } from './items-suppliers';
import { deletedDraft, historicalPosting, isQuarantine, mapStatus, MOVED_REASON_KINDS, startingReasonRows } from './inventory';

/**
 * Round 2 of the move (the platform's S3 / S5b documents and settings; rules in docs/data-move-rules.md):
 * gate entries, stock transfers, material issue slips with their returns, the receiving settings and the stock
 * adjustment approval threshold, the Job Card's stored stock check.
 */
export const GATE_STATUS: Record<string, string> = { open: 'open', received: 'received', returned: 'returned', cancelled: 'cancelled' };
export const TRANSFER_STATUS: Record<string, string> = { draft: 'draft', submitted: 'submitted', cancelled: 'cancelled' };
export const ISSUE_STATUS: Record<string, string> = { draft: 'draft', issued: 'issued', partially_returned: 'partially_returned', returned: 'returned', cancelled: 'cancelled' };

const day = (v: unknown) => localDay(dateOf(v));
const setting = (m: Move, key: string): unknown => m.src.all('inventorysettings').find((s) => s.settingKey === key && s.status !== 2)?.settingValue;
/** The current app's adjustment approval threshold (setting adjustment_approval_threshold, default 10,000) */
export const adjustmentThreshold = (m: Move): number => { const v = optNum(setting(m, 'adjustment_approval_threshold')); return v === null ? 10000 : v; };

/** Receiving settings and the stock adjustment approval rule, from the current app's settings (rules settings.*) */
const settingsStep: Step = {
  type: 'settings',
  label: 'Settings: receiving (over-receipt, batch required) and the stock adjustment approval threshold',
  plan: (m) => {
    const b = m.builder('settings', 'Settings: receiving (over-receipt, batch required) and the stock adjustment approval threshold');
    const over = setting(m, 'over_receipt_tolerance_percent');
    if (over !== undefined && over !== null && over !== '') {
      const v = Number(over);
      if (!(Number.isFinite(v) && v >= 0 && v <= 100)) m.problems.stop('settings.receiving', `over_receipt_tolerance_percent "${over}" is not a percentage from 0 to 100`);
      else b.row(settings, { id: m.id('setting', OVER_RECEIPT_PERCENT), tenantId: m.tenantId, key: OVER_RECEIPT_PERCENT, value: v });
    }
    const batch = setting(m, 'require_batch_number');
    if (batch !== undefined && batch !== null && batch !== '') {
      const v = batch === true || batch === 'true' || batch === 1 || batch === '1' ? true : batch === false || batch === 'false' || batch === 0 || batch === '0' ? false : null;
      if (v === null) m.problems.stop('settings.receiving', `require_batch_number "${batch}" is not true or false`);
      else b.row(settings, { id: m.id('setting', BATCH_REQUIRED), tenantId: m.tenantId, key: BATCH_REQUIRED, value: v });
    }
    // The current app asks approval of an adjustment worth more than the threshold: two bands (min ≤ value < max)
    const t = adjustmentThreshold(m);
    const above = Math.round((t + 0.01) * 100) / 100;
    b.rows(approvalRules, [
      { id: m.id('approval_rule', 'ADJ:up_to'), tenantId: m.tenantId, docType: 'ADJ', name: `Up to ₹${t}: approved on submit (the current app's adjustment approval threshold)`, minAmount: null, maxAmount: dec(above, 2), steps: [], status: 1 },
      { id: m.id('approval_rule', 'ADJ:above'), tenantId: m.tenantId, docType: 'ADJ', name: `Above ₹${t}: approved by stockAdjustment_approve (the current app's adjustment approval threshold)`, minAmount: dec(above, 2), maxAmount: null, steps: [{ label: 'Approve', permission: 'stockAdjustment_approve' }], status: 1 },
      // The same for the Stock Entry (0231: the adjustment's increases and decreases are Material Receipts and Issues)
      { id: m.id('approval_rule', 'STE:up_to'), tenantId: m.tenantId, docType: 'STE', name: `Up to ₹${t}: approved on submit (the current app's adjustment approval threshold)`, minAmount: null, maxAmount: dec(above, 2), steps: [], status: 1 },
      { id: m.id('approval_rule', 'STE:above'), tenantId: m.tenantId, docType: 'STE', name: `Above ₹${t}: approved by stockEntry_approve (the current app's adjustment approval threshold)`, minAmount: dec(above, 2), maxAmount: null, steps: [{ label: 'Approve', permission: 'stockEntry_approve' }], status: 1 },
    ]);
    b.note(`Stock adjustments above ₹${t} need approval (setting adjustment_approval_threshold${setting(m, 'adjustment_approval_threshold') === undefined ? ' not set: the current app\'s default' : ''})`);
    // The reasons the moved documents keep by id (an MR's purpose, a GRN QC's reject, an adjustment's): their starting lists
    const starting = startingReasonRows(m);
    b.rows(reasons, starting);
    b.note(`${starting.length} reasons (${MOVED_REASON_KINDS.join(', ')}): the platform's starting lists, which the moved documents name by code`);
    return b.build();
  },
};

/** Gate entries (GE): the lorry at the gate, before its GRN */
const gateStep: Step = {
  type: 'gate-entries',
  label: 'Gate entries',
  plan: (m) => {
    const b = m.builder('gate-entries', 'Gate entries');
    const rows: Record<string, unknown>[] = []; const lines: Record<string, unknown>[] = [];
    for (const ge of m.src.all('gateentries')) {
      b.read += 1;
      const at = `Gate entry ${ge.gateEntryNumber} (${ge._id})`;
      const status = mapStatus(m, 'gate_entry.status', GATE_STATUS, ge.entryStatus, ge, at, 'cancelled');
      if (!status) continue;
      const id = m.id('gateentries', ge._id);
      const poId = ge.purchaseOrder ? m.ref('purchaseorders', ge.purchaseOrder, `${at}'s PO`) : null;
      const supplierId = ge.supplier ? m.ref('suppliers', ge.supplier, `${at}'s supplier`) : null;
      const supplierName = text(ge.supplierName) ?? text(ge.supplierSnapshot?.name) ?? text(m.src.byId('suppliers', ge.supplier)?.supplierName);
      if (!supplierName) { m.problems.stop('gate_entry.supplier', `${at}: no supplier name`); continue; }
      const gateInAt = dateOf(ge.gateInAt) ?? dateOf(ge.createdAt);
      b.doc({ id, docType: 'GATE', number: ge.gateEntryNumber, status, createdBy: m.user(ge.createdBy, `${at} (created by)`), createdAt: ge.createdAt, updatedAt: ge.updatedAt, source: { collection: 'gateentries', id: String(ge._id), status: isDeleted(ge) ? 'deleted' : String(ge.entryStatus) }, from: poId ? [{ id: poId, relation: 'arrived_as' }] : [] });
      rows.push({
        id, tenantId: m.tenantId, companyId: m.companyId, plantId: m.plantId, poId, supplierId, supplierName, supplierSnapshot: ge.supplierSnapshot ? { ...ge.supplierSnapshot, movedFrom: 'the current app' } : null,
        gateInAt: gateInAt ?? m.cfg.goLive, vehicleNo: text(ge.vehicleNumber), driverName: text(ge.driverName), driverPhone: text(ge.driverPhone), transporterName: text(ge.transporterName), lrNo: text(ge.lrNumber),
        challanNo: text(ge.challanNumber), challanDate: day(ge.challanDate), supplierInvoiceNo: text(ge.supplierInvoiceNo), supplierInvoiceDate: day(ge.supplierInvoiceDate),
        packages: optNum(ge.numberOfPackages) === null ? null : Math.round(num(ge.numberOfPackages)), unordered: !!ge.unordered, grnId: null,
        returnReason: status === 'returned' ? (text(ge.returnReason) ?? 'Sent back at the gate in the current app') : null, returnedAt: status === 'returned' ? dateOf(ge.returnedAt ?? ge.updatedAt) : null,
        returnedBy: status === 'returned' ? m.user(ge.returnedBy ?? ge.updatedBy, `${at} (sent back by)`) : null, remarks: text(ge.remarks),
        createdBy: m.user(ge.createdBy, `${at} (created by)`), createdAt: ge.createdAt ?? m.cfg.goLive, updatedAt: ge.updatedAt ?? ge.createdAt ?? m.cfg.goLive,
      });
      (ge.items ?? []).forEach((l: Doc, i: number) => {
        const qty = num(l.challanQty);
        if (qty < 0) { m.problems.stop('gate_entry.lines', `${at} line ${i + 1}: challan quantity ${l.challanQty}`); return; }
        lines.push({ id: m.id('gateentries.items', l._id ?? `${ge._id}:${i}`), tenantId: m.tenantId, gateEntryId: id, lineNo: i + 1, poLineId: l.poItemId ? m.id('purchaseorders.items', l.poItemId) : null, itemName: text(l.itemName) ?? '(no name)', uom: unitName(l.unit) ?? text(l.unit), challanQuantity: dec(qty, 3) });
      });
    }
    b.rows(gateEntries, rows); b.rows(gateEntryLines, lines);
    return b.build();
  },
};

/** Stock transfers (TRF) and material issue slips (MI) with their returns: their stock is in the opening stock */
const stockDocumentsStep: Step = {
  type: 'stock-documents',
  label: 'Stock transfers and material issue slips (with their returns)',
  plan: (m) => {
    const b = m.builder('stock-documents', 'Stock transfers and material issue slips (with their returns)');
    const tRows: Record<string, unknown>[] = []; const tLines: Record<string, unknown>[] = [];
    for (const t of m.src.all('stocktransfers')) {
      b.read += 1;
      const at = `Stock transfer ${t.transferNumber} (${t._id})`;
      const deleted = deletedDraft(t, 'transferStatus');
      const status = deleted ? 'draft' : mapStatus(m, 'transfer.status', TRANSFER_STATUS, t.transferStatus, t, at, 'cancelled');
      if (!status) continue;
      const purpose = String(t.purpose ?? '');
      if (!['putaway', 'transfer', 'release_from_quarantine', 'scrap'].includes(purpose)) { m.problems.stop('transfer.purpose', `${at}: purpose "${t.purpose}"`); continue; }
      const id = m.id('stocktransfers', t._id);
      const posted = status === 'submitted' || (status === 'cancelled' && !!t.postedAt);
      b.doc({ id, docType: 'TRF', number: t.transferNumber, status, createdBy: m.user(t.createdBy, `${at} (created by)`), createdAt: t.createdAt, updatedAt: t.updatedAt, source: { collection: 'stocktransfers', id: String(t._id), status: isDeleted(t) ? 'deleted' : String(t.transferStatus) } });
      const postedDocId = posted ? historicalPosting(b, m, `${t._id}:post`, `${t.transferNumber}-POST`, id, dateOf(t.postedAt), m.user(t.postedBy, `${at} (submitted by)`), 'Submitted in the current app: its movement is in the opening stock of the move') : null;
      tRows.push({
        id, tenantId: m.tenantId, companyId: m.companyId, plantId: m.plantId, purpose, fromLocationId: t.fromLocation ? m.ref('inventorylocations', t.fromLocation, `${at}'s from location`) : null,
        toLocationId: t.toLocation ? m.ref('inventorylocations', t.toLocation, `${at}'s to location`) : null, transferDate: day(t.transferDate) ?? day(t.createdAt), reason: text(t.reason) ?? text(t.cancelReason),
        postedDocId, postedBy: posted ? m.user(t.postedBy, `${at} (submitted by)`) : null, postedAt: posted ? dateOf(t.postedAt) : null, reversalDocId: null,
        deletedAt: deleted ? (dateOf(t.updatedAt) ?? m.cfg.goLive) : null, createdBy: m.user(t.createdBy, `${at} (created by)`), createdAt: t.createdAt ?? m.cfg.goLive, updatedAt: t.updatedAt ?? t.createdAt ?? m.cfg.goLive,
      });
      (t.items ?? []).forEach((l: Doc, i: number) => {
        const lat = `${at} line ${i + 1} (${l.itemName})`;
        const item = itemOf(m, l, lat);
        if (!item) return;
        const q = stockQty(m, l, num(l.quantity), lat, item);
        if (!q || q.stock <= 0) { if (q) m.problems.stop('transfer.lines', `${lat}: quantity ${l.quantity}`); return; }
        const from = m.ref('inventorylocations', t.fromLocation, `${lat}'s from location`);
        if (!from) return;
        tLines.push({ id: m.id('stocktransfers.items', l._id ?? `${t._id}:${i}`), tenantId: m.tenantId, transferId: id, lineNo: i + 1, itemId: item.id, storageLocationId: from, batch: text(l.batchNumber) ?? '', stockType: isQuarantine(m, t.fromLocation) ? 'blocked' : 'unrestricted', quantity: dec(q.stock, 3), remarks: text(l.remarks) });
      });
    }
    b.rows(stockTransfers, tRows); b.rows(stockTransferLines, tLines);

    const iRows: Record<string, unknown>[] = []; const iLines: Record<string, unknown>[] = []; const lots: Record<string, unknown>[] = []; const returns: Record<string, unknown>[] = [];
    for (const mi of m.src.all('materialissues')) {
      b.read += 1;
      const at = `Material issue ${mi.issueNumber} (${mi._id})`;
      const deleted = deletedDraft(mi, 'issueStatus');
      const status = deleted ? 'draft' : mapStatus(m, 'issue.status', ISSUE_STATUS, mi.issueStatus, mi, at, 'cancelled');
      if (!status) continue;
      const id = m.id('materialissues', mi._id);
      const mrId = m.ref('materialrequisitions', mi.materialRequisition, `${at}'s MR`);
      const issuedTo = m.user(mi.issuedTo, `${at} (issued to)`);
      if (!mrId || !issuedTo) { if (!issuedTo) m.problems.stop('issue.issued_to', `${at}: issued to nobody`); continue; }
      const issued = ['issued', 'partially_returned', 'returned'].includes(status) || (status === 'cancelled' && !!mi.issuedAt);
      b.doc({ id, docType: 'MI', number: mi.issueNumber, status, createdBy: m.user(mi.createdBy, `${at} (created by)`), createdAt: mi.createdAt, updatedAt: mi.updatedAt, source: { collection: 'materialissues', id: String(mi._id), status: isDeleted(mi) ? 'deleted' : String(mi.issueStatus) }, from: [{ id: mrId, relation: 'issued_as' }, ...(mi.amendedFrom ? [{ id: m.ref('materialissues', mi.amendedFrom, `${at}: the slip it amends`), relation: 'amended_as' }] : [])] });
      const postedDocId = issued ? historicalPosting(b, m, `${mi._id}:issue`, `${mi.issueNumber}-ISSUE`, id, dateOf(mi.issuedAt), m.user(mi.issuedBy, `${at} (issued by)`), 'Issued in the current app: its movement is in the opening stock of the move') : null;
      iRows.push({
        id, tenantId: m.tenantId, companyId: m.companyId, plantId: m.plantId, mrId, issueDate: day(mi.issueDate) ?? day(mi.createdAt), issuedTo, operatorId: mi.operator ? m.user(mi.operator, `${at} (operator)`) : null,
        departmentId: mi.department ? m.ref('departments', mi.department, `${at}'s department`) : null, remarks: text(mi.remarks), postedDocId, issuedAt: issued ? dateOf(mi.issuedAt) : null,
        issuedBy: issued ? m.user(mi.issuedBy, `${at} (issued by)`) : null, reversalDocId: null, deletedAt: deleted ? (dateOf(mi.updatedAt) ?? m.cfg.goLive) : null,
        createdBy: m.user(mi.createdBy, `${at} (created by)`), createdAt: mi.createdAt ?? m.cfg.goLive, updatedAt: mi.updatedAt ?? mi.createdAt ?? m.cfg.goLive,
      });
      const lineIds: (string | null)[] = []; const factors: number[] = [];
      (mi.items ?? []).forEach((l: Doc, i: number) => {
        const lat = `${at} line ${i + 1} (${l.itemName})`;
        lineIds.push(null); factors.push(1);
        const item = itemOf(m, l, lat);
        if (!item) return;
        if (!l.mrItemId) { m.problems.stop('issue.lines', `${lat}: it names no MR line`); return; }
        const asked = num(l.issuedQty) > 0 ? num(l.issuedQty) : num(l.requestedQty);
        if (asked <= 0) { b.note(`${lat}: nothing issued or asked: not moved`); return; }
        const q = stockQty(m, l, asked, lat, item);
        if (!q) return;
        const lineId = m.id('materialissues.items', l._id ?? `${mi._id}:${i}`);
        lineIds[i] = lineId; factors[i] = q.factor;
        iLines.push({ id: lineId, tenantId: m.tenantId, issueId: id, lineNo: i + 1, mrLineId: m.id('materialrequisitions.items', l.mrItemId), itemId: item.id, quantity: dec(q.stock, 3), storageLocationId: l.fromLocation ? m.ref('inventorylocations', l.fromLocation, `${lat}'s location`) : null, batch: text(l.batchNumber), remarks: text(l.remarks) });
        if (!issued || !postedDocId) return;
        // Where the goods came from: the stock rows it took (the current app's allocations), else its own location and batch
        const allocations: Doc[] = (l.stockAllocations ?? []).length ? l.stockAllocations : [{ inventoryStock: l.inventoryStock, quantity: num(l.issuedQty) * q.factor }];
        allocations.forEach((a, k) => {
          const row = a.inventoryStock ? m.src.byId('inventorystocks', a.inventoryStock) : undefined;
          const loc = row?.location ?? l.fromLocation;
          const locId = loc ? m.ref('inventorylocations', loc, `${lat}'s lot`) : null;
          if (!locId) { m.problems.stop('issue.lots', `${lat}: the stock it was issued from is not known`); return; }
          const qty = num(a.quantity);
          lots.push({ id: m.id('materialissues.lots', `${mi._id}:${i}:${k}`), tenantId: m.tenantId, lineId, storageLocationId: locId, batch: text(row?.batchNumber ?? l.batchNumber) ?? '', quantity: dec(qty, 3), value: dec(qty * num(row?.rate ?? l.rate / q.factor), 4), materialDocId: postedDocId });
        });
      });
      (mi.returns ?? []).forEach((r: Doc, k: number) => {
        const lineId = lineIds[num(r.itemIndex)];
        if (!lineId) { m.problems.stop('issue.returns', `${at} return ${k + 1}: it names line ${num(r.itemIndex) + 1}, which is not moved`); return; }
        const qty = num(r.returnedQty) * factors[num(r.itemIndex)];
        if (qty <= 0) return;
        const returnTo = r.returnTo === 'quarantine' ? 'quarantine' : 'stock';
        const docId = historicalPosting(b, m, `${mi._id}:return:${k}`, `${mi.issueNumber}-R${k + 1}`, id, dateOf(r.returnDate), m.user(r.returnedBy, `${at} return ${k + 1} (by)`), 'Returned from production in the current app: in the opening stock of the move');
        returns.push({ id: m.id('materialissues.returns', `${mi._id}:${k}`), tenantId: m.tenantId, issueId: id, lineId, returnNo: k + 1, returnDate: day(r.returnDate) ?? day(mi.updatedAt), quantity: dec(qty, 3), returnTo, reason: text(r.reason) ?? 'Returned in the current app', materialDocId: docId, returnedBy: m.user(r.returnedBy, `${at} return ${k + 1} (by)`), createdAt: dateOf(r.returnDate) ?? m.cfg.goLive });
      });
    }
    b.rows(materialIssues, iRows); b.rows(materialIssueLines, iLines); b.rows(materialIssueLots, lots); b.rows(materialIssueReturns, returns);
    // A gate entry names the GRN that took it (written after the GRNs, which name their gate entry)
    const taken = m.src.all('gateentries').filter((ge) => ge.grn && m.src.byId('grns', ge.grn)).map((ge) => ({ id: m.id('gateentries', ge._id), grnId: m.id('grns', ge.grn) }));
    if (taken.length) b.run('gate entries: the GRN that took each', async (tx) => {
      for (const t of taken) await tx.execute(sql`update gate_entries set grn_id = ${t.grnId} where id = ${t.id} and grn_id is null`);
    });
    return b.build();
  },
};

/** Orders the moved dispatches deliver in full (every batch, for an order in batches): what the platform closes */
export const FULLY_DISPATCHED = `
  with sent as (select l.order_id, l.batch_id, sum(l.quantity) as qty from dispatch_lines l join documents dd on dd.id = l.dispatch_id where dd.status <> 'cancelled' group by 1, 2)
  select o.id from orders_received o join documents d on d.id = o.id
  where d.status in ('complete', 'closed') and (
    (not exists (select 1 from order_batches b where b.order_id = o.id) and coalesce((select sum(qty) from sent where sent.order_id = o.id), 0) >= o.quantity)
    or (exists (select 1 from order_batches b where b.order_id = o.id) and not exists (select 1 from order_batches b where b.order_id = o.id
      and coalesce((select sum(qty) from sent where sent.order_id = o.id and sent.batch_id = b.id), 0) < b.quantity)))`;

/** C (lead, 2026-11-01): an order the current app dispatched in full is closed, as the platform's dispatch closes it */
const ordersClosedStep: Step = {
  type: 'orders-closed',
  label: 'Orders dispatched in full: closed',
  plan: (m) => {
    const b = m.builder('orders-closed', 'Orders dispatched in full: closed');
    b.run('orders dispatched in full: closed, with their change document', async (tx, tenantId) => {
      const res = await tx.execute(sql.raw(`select id from (${FULLY_DISPATCHED}) x where id in (select id from documents where status = 'complete')`));
      for (const r of res.rows as { id: string }[]) {
        await tx.execute(sql`update documents set status = 'closed', updated_at = now() where id = ${r.id} and status = 'complete'`);
        await tx.execute(sql`insert into change_log (id, tenant_id, doc_type, doc_id, action, changes, reason, user_id, at)
          values (${m.id('orders.closed', r.id)}, ${tenantId}, 'OR', ${r.id}, 'transition', ${JSON.stringify([{ field: 'status', from: 'complete', to: 'closed' }])}::jsonb,
            'Dispatched in full in the current app: closed at the move', null, ${m.cfg.goLive}) on conflict (id) do nothing`);
      }
    });
    return b.build();
  },
};

/**
 * Manufacturing F7: the current app kept no finished goods stock, and a dispatch now takes its pieces from the
 * finished goods store. Each order still open for dispatch gets what its moved jobs produced and did not dispatch, as
 * opening finished goods stock (the platform's FinishedGoodsOpeningService; after the orders dispatched in full are closed)
 */
const finishedGoodsOpeningStep: Step = {
  type: 'finished-goods-opening',
  label: 'Moved jobs\' pieces still to dispatch: opening finished goods stock',
  plan: (m) => {
    const b = m.builder('finished-goods-opening', 'Moved jobs\' pieces still to dispatch: opening finished goods stock');
    b.run('opening finished goods stock, per order, by the platform', async (tx, tenantId) => {
      await m.platform().openingFinishedGoods(tx, tenantId);
    });
    return b.build();
  },
};

export { settingsStep, gateStep, stockDocumentsStep, ordersClosedStep, finishedGoodsOpeningStep };

/** The current app's audit log models → the moved record's collection and the platform's change-document type */
export const AUDIT_MODELS: Record<string, [string, string]> = {
  MaterialRequisition: ['materialrequisitions', 'MR'], VendorRFQ: ['vendorrfqs', 'RFQ'], VendorQuote: ['vendorquotes', 'QT'], QuotationReview: ['quotationreviews', 'QR'],
  PurchaseOrder: ['purchaseorders', 'PO'], GRN: ['grns', 'GRN'], PurchaseReturn: ['purchasereturns', 'PRET'], DebitNote: ['debitnotes', 'DN'], StockAdjustment: ['stockadjustments', 'ADJ'],
  InventoryAudit: ['inventoryaudits', 'AUD'], GateEntry: ['gateentries', 'GATE'], StockTransfer: ['stocktransfers', 'TRF'], MaterialIssue: ['materialissues', 'MI'],
  OrderReceived: ['orderreceiveds', 'OR'], SalesOrderBooking: ['salesorderbookings', 'SOB'], ArtWork: ['artworks', 'AW'], JobSheetPreparation: ['jobsheetpreparations', 'JS'],
  JobCardGenerate: ['jobcardgenerates', 'JC'], Dispatch: ['dispatches', 'DSP'], PrintingPlate: ['printingplates', 'PS'], CoatingPlate: ['coatingplates', 'PS'], DieDrawing: ['diedrawings', 'PS'],
  Foils: ['foils', 'PS'], Emboss: ['embosses', 'PS'], Supplier: ['suppliers', 'SUPPLIER'], Paper: ['paper', 'ITEM'], InkAndChemical: ['inkandchemicals', 'ITEM'], Client: ['clients', 'CLIENT'],
  Product: ['products', 'PRODUCT'], Category: ['categories', 'CATEGORY'], PaperType: ['papertypes', 'PAPER_TYPE'], OrderMode: ['ordermodes', 'ORDER_MODE'], Machine: ['machines', 'MACHINE'],
  User: ['users', 'USER'], Role: ['roles', 'ROLE'], Department: ['departments', 'DEPARTMENT'], Designation: ['designations', 'DESIGNATION'],
  Coating: ['coatings', 'PROCESS_OPTION'], Lamination: ['laminations', 'PROCESS_OPTION'], Binding: ['bindings', 'PROCESS_OPTION'], Pesting: ['pestings', 'PROCESS_OPTION'],
  OffsetDie: ['offsetdies', 'TOOL'], EmbossBlock: ['embossblocks', 'TOOL'], FoilsBlock: ['foilsblocks', 'TOOL'],
};
const AUDIT_ACTIONS: Record<string, string> = { CREATE: 'create', UPDATE: 'update', DELETE: 'delete', CANCEL: 'cancel' };
const shown = (v: unknown) => { if (v === undefined || v === null) return null; const s = typeof v === 'object' ? JSON.stringify(v) : v; return typeof s === 'string' && s.length > 500 ? `${s.slice(0, 500)}…` : s; };

/** C (lead, 2026-11-01): the current app's audit log as change documents of the moved records, with their old values */
const auditHistoryStep: Step = {
  type: 'history',
  label: 'The current app\'s audit log, as change documents with their old values',
  plan: (m) => {
    const b = m.builder('history', 'The current app\'s audit log, as change documents with their old values');
    const rows: Record<string, unknown>[] = [];
    const skipped = new Map<string, number>();
    for (const log of m.src.all('auditlogs')) {
      b.read += 1;
      const model = AUDIT_MODELS[String(log.moduleName)];
      const action = AUDIT_ACTIONS[String(log.action)];
      const src = model && log.documentId ? m.src.byId(model[0], log.documentId) : undefined;
      if (!model || !action || !src) { skipped.set(String(log.moduleName), (skipped.get(String(log.moduleName)) ?? 0) + 1); continue; }
      const prev = (log.previousData ?? {}) as Doc; const next = (log.newData ?? {}) as Doc;
      const fields: string[] = (log.changedFields ?? []).length ? log.changedFields : action === 'update' ? [...new Set([...Object.keys(prev), ...Object.keys(next)])].filter((k) => JSON.stringify(prev[k]) !== JSON.stringify(next[k])) : [];
      const user = log.userId && m.src.byId('users', log.userId) ? m.id('users', log.userId) : null;
      rows.push({
        id: m.id('auditlogs', log._id), tenantId: m.tenantId, docType: model[1], docId: m.id(model[0], src._id), action,
        changes: fields.slice(0, 60).map((field) => ({ field, from: shown(prev[field]), to: shown(next[field]) })),
        reason: `The current app's audit log (${log.action} ${log.moduleName}${log.userName ? ` by ${log.userName}` : ''})${text(log.reason) ? `: ${text(log.reason)}` : ''}`,
        userId: user, at: dateOf(log.createdAt) ?? m.cfg.goLive,
      });
    }
    b.rows(changeLog, rows);
    if (skipped.size) b.note(`Audit log entries of records not moved (or of models the move does not carry), kept in the current app's read-only database: ${[...skipped].map(([k, n]) => `${k} ${n}`).join(', ')}`);
    return b.build();
  },
};

export { auditHistoryStep };
