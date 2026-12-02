/**
 * The list buttons' documents (frontend/e2e/list-filters.spec.js; main:backend/scripts/e2e-server.js POST /seed-list-docs):
 *   POST /seed-list-docs { model, field, number, prefix, docs: [{ status, n, extra }] } → { inserted }
 * n documents of each of the current app's statuses, numbered <prefix>-<status>-<i> (extra.<number field> renames one),
 * written straight into the platform's tables as the current app's seed writes its collections: a registry row in the
 * platform status the current status reads as (the compat layer's words, below) and the document's own row, linked to
 * one PO, GRN, purchase return and MR made here for them. The current app's extra flags become the platform facts the
 * lists read: qcSubmittedAt → sent to QC (grns.sent_to_qc_at), retestPending → a return line waiting for its retest.
 * The current app's deleted document has no platform kind (these documents are never deleted): none is made.
 * A status the platform has no word for (a debit note "partially_settled") is refused: the spec seeds the platform's.
 */
import { randomUUID } from 'node:crypto';

const STATUS = {
  GRN: { draft: 'draft', pending_qc: 'sent_to_qc', qc_passed: 'qc_passed', qc_failed: 'qc_failed', posted: 'qc_done', cancelled: 'cancelled' },
  GateEntry: { open: 'open', received: 'received', returned: 'returned', cancelled: 'cancelled' },
  PurchaseReturn: {
    draft: 'draft', submitted: 'draft', sent_to_vendor: 'sent', acknowledged: 'sent', disputed: 'sent', replacement_pending: 'replacement_pending',
    debit_note_raised: 'debit_note_raised', closed: 'closed', replacement_received: 'closed', credit_received: 'closed', cancelled: 'cancelled',
  },
  DebitNote: { draft: 'raised', sent: 'raised', accepted: 'raised', raised: 'raised', disputed: 'disputed', settled: 'settled', cancelled: 'cancelled' },
  MaterialIssue: { draft: 'draft', issued: 'issued', partially_returned: 'partially_returned', returned: 'returned', cancelled: 'cancelled' },
  StockTransfer: { draft: 'draft', submitted: 'submitted', cancelled: 'cancelled' },
  StockAdjustment: { draft: 'draft', pending_approval: 'pending_approval', approved: 'approved', rejected: 'rejected', posted: 'posted', cancelled: 'cancelled' },
};
const DOC_TYPE = { GRN: 'GRN', GateEntry: 'GATE', PurchaseReturn: 'PR', DebitNote: 'DN', MaterialIssue: 'MI', StockTransfer: 'TRF', StockAdjustment: 'ADJ' };
const SENT_TO_QC = ['sent_to_qc', 'qc_passed', 'qc_failed', 'qc_done'];

export const handlers = (kit) => {
  const { requirePlatform, schema } = kit;
  const { sql } = requirePlatform('drizzle-orm');
  const { ItemsService } = requirePlatform('./dist/modules/masters/items.service.js');

  /** A reason of the Reasons master the seeded documents keep by id: the company's, made when it has none */
  const reasonId = async (ctx, kind, code, label) => {
    await ctx.tx.execute(sql`insert into reasons (tenant_id, kind, code, label) values (${ctx.tenantId}, ${kind}, ${code}, ${label}) on conflict do nothing`);
    return (await ctx.tx.execute(sql`select id from reasons where kind = ${kind} and code = ${code}`)).rows[0].id;
  };

  /** A registry row: the document's number and status at the session's company and plant */
  const register = (ctx, b, { id, docType, number, status }) => ctx.tx.execute(sql`
    insert into documents (id, tenant_id, doc_type, number, status, company_id, plant_id, created_by)
    values (${id}, ${ctx.tenantId}, ${docType}, ${number}, ${status}, ${b.companyId}, ${b.plantId}, ${ctx.userId})`);

  /**
   * What the seeded documents hang on: the session's org, supplier and user, an item, one PO with a line, and only what
   * the list needs besides (never a document of the list itself, which would change its counts): an MR for issue
   * slips. A return has its own GRN and a debit note its own return (one return per GRN, one debit note per return)
   */
  const base = async (ctx, model) => {
    const s = kit.session();
    const b = {
      companyId: await kit.platformId(ctx.tx, schema.companies, s.org.companyId, 'No company'),
      plantId: await kit.platformId(ctx.tx, schema.plants, s.org.plantId, 'No plant'),
      storeId: await kit.platformId(ctx.tx, schema.storageLocations, s.bin.id, 'No bin'),
      supplierId: await kit.platformId(ctx.tx, schema.suppliers, s.supplier.id, 'No supplier'),
      userId: ctx.userId,
    };
    b.itemId = (await kit.get(ItemsService).create(ctx, { itemType: 'other', name: `List seed item ${randomUUID().slice(0, 8)}`, stockUom: 'Kg' })).id;
    b.poId = randomUUID();
    await register(ctx, b, { id: b.poId, docType: 'PO', number: `LSPO-${b.poId.slice(0, 6)}`, status: 'sent' });
    await ctx.tx.execute(sql`
      insert into purchase_orders (id, tenant_id, company_id, plant_id, supplier_id, source, payment_terms, is_inter_state, taxable_amount, cgst_amount, sgst_amount, igst_amount, total_amount)
      values (${b.poId}, ${ctx.tenantId}, ${b.companyId}, ${b.plantId}, ${b.supplierId}, 'manual', 'net_30', false, 1000, 90, 90, 0, 1180)`);
    b.poLineId = randomUUID();
    await ctx.tx.execute(sql`
      insert into po_lines (id, tenant_id, po_id, line_no, item_id, quantity, uom, quantity_stock, factor, rate, gst_percent, taxable_amount, gst_amount, amount)
      values (${b.poLineId}, ${ctx.tenantId}, ${b.poId}, 1, ${b.itemId}, 100, 'Kg', 100, 1, 10, 18, 1000, 180, 1180)`);
    if (model === 'MaterialIssue') {
      b.mrId = randomUUID();
      await register(ctx, b, { id: b.mrId, docType: 'MR', number: `LSMR-${b.poId.slice(0, 6)}`, status: 'approved' });
      await ctx.tx.execute(sql`insert into material_requisitions (id, tenant_id, company_id, plant_id, mr_type) values (${b.mrId}, ${ctx.tenantId}, ${b.companyId}, ${b.plantId}, 'advance')`);
    }
    return b;
  };

  const grnRow = async (ctx, b, { number, status, sentToQc }) => {
    const id = randomUUID();
    await register(ctx, b, { id, docType: 'GRN', number, status });
    await ctx.tx.execute(sql`
      insert into grns (id, tenant_id, company_id, plant_id, po_id, supplier_id, storage_location_id, receipt_date, sent_to_qc_at)
      values (${id}, ${ctx.tenantId}, ${b.companyId}, ${b.plantId}, ${b.poId}, ${b.supplierId}, ${b.storeId}, current_date, ${sentToQc ? new Date() : null})`);
    return id;
  };
  const grnLine = async (ctx, b, grnId) => {
    const id = randomUUID();
    await ctx.tx.execute(sql`
      insert into grn_lines (id, tenant_id, grn_id, line_no, po_line_id, item_id, quantity, uom, received_stock, batch)
      values (${id}, ${ctx.tenantId}, ${grnId}, 1, ${b.poLineId}, ${b.itemId}, 10, 'Kg', 10, '')`);
    return id;
  };
  const returnRow = async (ctx, b, { number, status, grnId }) => {
    const id = randomUUID();
    await register(ctx, b, { id, docType: 'PR', number, status });
    await ctx.tx.execute(sql`
      insert into purchase_returns (id, tenant_id, company_id, plant_id, grn_id, po_id, supplier_id, raised_seq, is_inter_state, taxable_amount, cgst_amount, sgst_amount, igst_amount, total_amount)
      values (${id}, ${ctx.tenantId}, ${b.companyId}, ${b.plantId}, ${grnId}, ${b.poId}, ${b.supplierId}, 1, false, 0, 0, 0, 0, 0)`);
    return id;
  };

  /** One document of a list, in its platform status, with the platform facts the current app's extra flags stand for */
  const ROW = {
    GRN: async (ctx, b, { number, status, extra }) => {
      const grnId = await grnRow(ctx, b, { number, status, sentToQc: SENT_TO_QC.includes(status) || !!extra.qcSubmittedAt });
      if (extra.retestPending) {
        // Rejected goods sent back for a retest (Material Review), not yet retested: a return line with stock to retest
        const lineId = await grnLine(ctx, b, grnId);
        const returnId = await returnRow(ctx, b, { number: `${number}-PR`, status: 'draft', grnId });
        await ctx.tx.execute(sql`
          insert into purchase_return_lines (tenant_id, return_id, line_no, grn_line_id, po_line_id, item_id, rejected_stock, rejection_reason_id, unit_value, gst_percent,
            blocked_location_id, blocked_batch, keep_location_id, keep_batch, retest_stock)
          values (${ctx.tenantId}, ${returnId}, 1, ${lineId}, ${b.poLineId}, ${b.itemId}, 2, ${await reasonId(ctx, 'grn_reject', 'PHYSICAL_DAMAGE', 'Physical damage')}, 10, 18, ${b.storeId}, '', ${b.storeId}, '', 2)`);
      }
    },
    GateEntry: (ctx, b, { id }) => ctx.tx.execute(sql`
      insert into gate_entries (id, tenant_id, company_id, plant_id, supplier_name, gate_in_at, unordered)
      values (${id}, ${ctx.tenantId}, ${b.companyId}, ${b.plantId}, 'Shree Paper Mart', now(), false)`),
    PurchaseReturn: async (ctx, b, { id, number }) => {
      const grnId = await grnRow(ctx, b, { number: `${number}-GRN`, status: 'qc_done', sentToQc: true });
      await ctx.tx.execute(sql`
        insert into purchase_returns (id, tenant_id, company_id, plant_id, grn_id, po_id, supplier_id, raised_seq, is_inter_state, taxable_amount, cgst_amount, sgst_amount, igst_amount, total_amount)
        values (${id}, ${ctx.tenantId}, ${b.companyId}, ${b.plantId}, ${grnId}, ${b.poId}, ${b.supplierId}, 1, false, 0, 0, 0, 0, 0)`);
    },
    DebitNote: async (ctx, b, { id, number, status }) => {
      const grnId = await grnRow(ctx, b, { number: `${number}-GRN`, status: 'qc_done', sentToQc: true });
      const returnId = await returnRow(ctx, b, { number: `${number}-PR`, status: 'debit_note_raised', grnId });
      await ctx.tx.execute(sql`
        insert into debit_notes (id, tenant_id, company_id, plant_id, return_id, po_id, supplier_id, is_inter_state, taxable_amount, cgst_amount, sgst_amount, igst_amount, total_amount, supplier_snapshot, cancelled_at)
        values (${id}, ${ctx.tenantId}, ${b.companyId}, ${b.plantId}, ${returnId}, ${b.poId}, ${b.supplierId}, false, 0, 0, 0, 0, 0, ${JSON.stringify({ name: 'Shree Paper Mart' })}::jsonb, ${status === 'cancelled' ? new Date() : null})`);
    },
    MaterialIssue: (ctx, b, { id }) => ctx.tx.execute(sql`
      insert into material_issues (id, tenant_id, company_id, plant_id, mr_id, issue_date, issued_to)
      values (${id}, ${ctx.tenantId}, ${b.companyId}, ${b.plantId}, ${b.mrId}, current_date, ${b.userId})`),
    StockTransfer: (ctx, b, { id }) => ctx.tx.execute(sql`
      insert into stock_transfers (id, tenant_id, company_id, plant_id, purpose, transfer_date)
      values (${id}, ${ctx.tenantId}, ${b.companyId}, ${b.plantId}, 'transfer', current_date)`),
    StockAdjustment: async (ctx, b, { id }) => ctx.tx.execute(sql`
      insert into stock_adjustments (id, tenant_id, company_id, plant_id, purpose, reason_id, posting_date)
      values (${id}, ${ctx.tenantId}, ${b.companyId}, ${b.plantId}, 'stock_reconciliation', ${await reasonId(ctx, 'stock_adjustment', 'FOUND', 'Found')}, current_date)`),
  };

  return {
    'POST /seed-list-docs': async ({ model, number: numberField, prefix, docs = [] } = {}) => kit.asAdmin(async (ctx) => {
      const statusOf = STATUS[model];
      if (!statusOf) throw new Error(`Unknown list model ${model}`);
      const b = await base(ctx, model);
      let inserted = 0;
      for (const { status, n = 1, extra = {} } of docs) {
        const platform = statusOf[status];
        if (!platform) throw new Error(`${model} has no "${status}" on the platform`);
        for (let i = 1; i <= n; i += 1) {
          // A number given in extra renames the document (one of them: the current app's seed sets it on every copy)
          const number = (n === 1 && extra[numberField]) || `${prefix}-${status}-${i}`;
          if (model === 'GRN') await ROW.GRN(ctx, b, { number, status: platform, extra });
          else {
            const id = randomUUID();
            await register(ctx, b, { id, docType: DOC_TYPE[model], number, status: platform });
            await ROW[model](ctx, b, { id, number, status: platform });
          }
          inserted += 1;
        }
      }
      return { inserted };
    }),
  };
};
