import { assertFresh } from '../../compat-version';
import { Body, Delete, Get, HttpCode, Param, Post, Put, Query, Res } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { qualified } from '../../../db/sql-helpers';
import type { Response } from 'express';
import { pagingOf } from '../../../common/paging';
import { assertCan, Principal } from '../../../core/authz/authz';
import { DomainError } from '../../../core/domain-error';
import { Ctx, DbService } from '../../../db/db.service';
import {
  changeLog, companies, documents, grns, items, storedFiles, materialRequisitions, mrLines, outboundMessages, poLines, purchaseOrders, quotes, suppliers,
} from '../../../db/schema';
import { OutboundService, PO_ORDER, whatsappAddressOf } from '../../../integration/messaging/outbound.service';
import { PoResendService } from '../../../integration/messaging/po-resend.service';
import { PoViewLinkService } from '../../../integration/po-view-links.service';
import { DocumentPdfService } from '../../../integration/pdf/document-pdf.service';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { DirectPoLineInput, DirectPoService } from '../../../modules/purchasing/direct-po.service';
import { EarlierQuotePoService } from '../../../modules/purchasing/earlier-quote-po.service';
import { PoProposalService } from '../../../modules/purchasing/po-proposal.service';
import { MrService } from '../../../modules/stock/mr.service';
import { ItemsService } from '../../../modules/masters/items.service';
import { PurchasingListsService } from '../../../modules/purchasing/purchasing-lists.service';
import { localToday, DEFAULT_TIME_ZONE } from '../../../common/local-dates';
import { overdueOf, stillDue } from '../../../modules/purchasing/domain/po-receipt-rules';
import { PoService } from '../../../modules/purchasing/po.service';
import { scopeOfAny } from '../../../core/authz/data-scope';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { legacyId, platformId } from '../../compat-ids';
import { oldListQuery } from '../../compat-shapes';
import { dayOf, defaultOrg, idIn, optionalIdIn, pageOf, people, person, read, refId, resolveItem, run } from '../shared';
import {
  changedLines, LineItem, oldPo, oldPoLine, oldPoMessage, oldPoRow, oldPoStats, PlatformPoLine, PlatformPoRow, poLabelOf, poListQuery, PoExtras,
} from './old-po';
import { NOT_POSTED } from '../../../modules/receiving/grn.service';
import { supplierMailOf } from '../../../modules/masters/address-contacts.service';

type Po = Awaited<ReturnType<PoService['get']>>;
type Body = Record<string, unknown>;
const NOT_FOUND = 'Purchase Order not found';

/** A feature of the current app's PO the platform does not have: refused with what to do instead (docs/compat-routes.md) */
import { inr } from '../rfq/old-rfq';
import { paperSpecs } from '../../../modules/inventory-desk/item-views';

/** The platform's refusal in the current app's words and code (409 / 422 → 400; its own 403 / 404 kept) */
const inOldWords = async <T>(po: { label: string; holdReason?: string | null } | undefined, work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (e) {
    if (!(e instanceof DomainError)) throw e;
    throw new CompatError([409, 422].includes(e.httpStatus) ? 400 : e.httpStatus, oldPoMessage(e.message, po));
  }
};

/** Create PO's refusals in the current app's codes: a changed draft stays 409 (the screen reloads the preview), the rest 400 */
const draftInOldWords = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (e) {
    if (!(e instanceof DomainError)) throw e;
    throw new CompatError(e.httpStatus === 422 ? 400 : e.httpStatus, oldPoMessage(e.message, undefined));
  }
};

/**
 * The current PO screens (PurchaseOrderPage, PurchaseOrderDoc, PoSupplierPanel, OldQuotesPoDialog, the GRN form's
 * PO list) on the platform's purchase orders: PoService (draft edits, send, hold / resume, cancel, delivery reminder),
 * PoResendService (email / WhatsApp again), DocumentPdfService (the PDF), EarlierQuotePoService (a PO from an earlier
 * quote) and PurchasingListsService (the list, its counts, the POs open for receipt). The platform makes POs only from a
 * quotation review or an earlier quote and has no PO approval, revision, amendment, short close by the buyer or
 * delete: those routes answer 400 with what to do instead.
 */
@CompatController('inventory/purchase-order')
export class CompatPoController {
  constructor(
    private readonly db: DbService,
    private readonly pos: PoService,
    private readonly lists: PurchasingListsService,
    private readonly earlier: EarlierQuotePoService,
    private readonly direct: DirectPoService,
    private readonly proposals: PoProposalService,
    private readonly mrs: MrService,
    private readonly items: ItemsService,
    private readonly resends: PoResendService,
    private readonly links: PoViewLinkService,
    private readonly pdfs: DocumentPdfService,
    private readonly outbound: OutboundService,
  ) {}

  private async owned(ctx: Ctx, who: Principal, id: unknown, permission: string) {
    const po = await this.pos.get(ctx, await platformId(ctx.tx, purchaseOrders, id, NOT_FOUND));
    // A draft deleted (its deletion flag) is not found, as in the current app
    if (po.deletedAt) throw new CompatError(404, NOT_FOUND);
    assertCan(who, permission, { companyId: po.companyId, plantId: po.plantId }, `work on ${po.label}`);
    return po;
  }

  /** Lines as the list and the GRN form read them, for several POs at once */
  private async linesOf(ctx: Ctx, poIds: string[]) {
    const out = new Map<string, ReturnType<typeof oldPoLine>[]>();
    if (!poIds.length) return out;
    const rows = await ctx.tx.select({ l: poLines, itemName: items.name, stockUom: items.stockUom, itemType: items.itemType, code: items.code, hsnCode: items.hsnCode, isInterState: purchaseOrders.isInterState })
      .from(poLines).innerJoin(items, eq(items.id, poLines.itemId)).innerJoin(purchaseOrders, eq(purchaseOrders.id, poLines.poId))
      .where(inArray(poLines.poId, poIds)).orderBy(asc(poLines.lineNo));
    const specs = await paperSpecs(ctx, rows.map((r) => r.l.itemId));
    for (const r of rows) {
      const l = r.l;
      const line: PlatformPoLine = {
        id: l.id, lineNo: l.lineNo, itemId: l.itemId, itemName: r.itemName, stockUom: r.stockUom, mrLineId: l.mrLineId, rfqLineId: l.rfqLineId, quantity: Number(l.quantity), uom: l.uom,
        quantityStock: Number(l.quantityStock), factor: Number(l.factor), rate: Number(l.rate), rateLocked: l.rateLocked, discountPercent: Number(l.discountPercent), gstPercent: Number(l.gstPercent),
        taxableAmount: Number(l.taxableAmount), gstAmount: Number(l.gstAmount), amount: Number(l.amount), receivedStock: Number(l.receivedStock), closedShortStock: Number(l.closedShortStock), status: l.status,
      };
      out.set(l.poId, [...(out.get(l.poId) ?? []), oldPoLine(line, { itemType: r.itemType, code: r.code, hsnCode: r.hsnCode, specification: specs.get(l.itemId) }, r.isInterState)]);
    }
    return out;
  }

  /** The PO in the current app's shape, with what it populates (supplier, MRs, RFQ, review, GRNs, users, messages) */
  private async full(ctx: Ctx, po: Po) {
    const [live] = await ctx.tx.select().from(suppliers).where(eq(suppliers.id, po.supplierId));
    const itemIds = [...new Set(po.lines.map((l) => l.itemId))];
    const itemList = itemIds.length ? await ctx.tx.select({ id: items.id, itemType: items.itemType, code: items.code, hsnCode: items.hsnCode }).from(items).where(inArray(items.id, itemIds)) : [];
    const specs = await paperSpecs(ctx, itemIds);
    const mrLineIds = po.lines.map((l) => l.mrLineId).filter((v): v is string => !!v);
    const mrs = mrLineIds.length ? await ctx.tx.selectDistinct({ id: materialRequisitions.id, number: documents.number, requiredBy: materialRequisitions.requiredBy }).from(mrLines)
      .innerJoin(materialRequisitions, eq(materialRequisitions.id, mrLines.mrId)).innerJoin(documents, eq(documents.id, materialRequisitions.id)).where(inArray(mrLines.id, mrLineIds)) : [];
    // Lines bought for a job (or an MR) since cancelled: the buyer closes them short or lets them come in as stock
    const gone = mrLineIds.length ? (await ctx.tx.execute<{ id: string; job: string | null; mr: string | null }>(sql`
      select l.id, jd.number as job, md.number as mr from mr_lines l join material_requisitions m on m.id = l.mr_id join documents md on md.id = m.id
      left join documents jd on jd.id = m.job_doc_id
      where l.id in ${mrLineIds} and (md.status = 'cancelled' or jd.status = 'cancelled')`)).rows : [];
    // The job each line buys for (the PDF's work order tag, page 19): its MR's job, or the jobs a stock MR's line was
    // pegged to; only the job's quantity is tagged (stock units), the rest of the line is plain stock
    const tags = mrLineIds.length ? (await ctx.tx.execute<{ id: string; job: string; q: string }>(sql`
      select l.id, jd.number as job, coalesce(l.approved_qty, l.quantity) as q from mr_lines l join material_requisitions m on m.id = l.mr_id
      join documents jd on jd.id = m.job_doc_id where l.id in ${mrLineIds} and jd.status <> 'cancelled'
      union all
      select p.supply_line_id as id, jd.number as job, p.quantity as q from mr_line_pegs p join mr_lines dl on dl.id = p.demand_line_id
      join material_requisitions dm on dm.id = dl.mr_id join documents jd on jd.id = dm.job_doc_id
      where p.supply_line_id in ${mrLineIds} and jd.status <> 'cancelled'`)).rows : [];
    const forJobs = new Map<string, { job: string; quantity: number }[]>();
    // One tag a work order (two of its lines on one PO line: their quantities added)
    for (const t of tags) {
      const list = forJobs.get(t.id) ?? [];
      const same = list.find((j) => j.job === t.job);
      if (same) same.quantity = Math.round((same.quantity + Number(t.q)) * 1000) / 1000;
      else list.push({ job: t.job, quantity: Number(t.q) });
      forJobs.set(t.id, list);
    }
    const docOf = async (id: string | null) => (id ? (await ctx.tx.select({ id: documents.id, number: documents.number, status: documents.status }).from(documents).where(eq(documents.id, id)))[0] ?? null : null);
    const rfq = await docOf(po.rfqId);
    const review = await docOf(po.reviewId);
    // Its GRNs: every GRN with a line of it (one GRN may take several POs of the supplier, report 2026-12-01 item 18)
    const grnRows = await ctx.tx.select({ id: grns.id, number: documents.number, status: documents.status }).from(grns).innerJoin(documents, eq(documents.id, grns.id))
      .where(sql`exists (select 1 from grn_lines gl join po_lines pl on pl.id = gl.po_line_id where gl.grn_id = ${qualified(grns.id)} and pl.po_id = ${po.id})`).orderBy(asc(documents.createdAt));
    // What GRNs not yet checked (a draft, at QC) hold of each line: a new GRN only gets the rest
    const openGrns = (await ctx.tx.execute<{ po_line_id: string; q: string; numbers: string }>(sql`
      select gl.po_line_id, sum(gl.quantity) as q, string_agg(distinct d.number, ', ') as numbers
      from grn_lines gl join grns g on g.id = gl.grn_id join documents d on d.id = g.id join po_lines pl on pl.id = gl.po_line_id
      where pl.po_id = ${po.id} and d.status in ${NOT_POSTED} group by gl.po_line_id`)).rows;
    const [head] = await ctx.tx.select({ createdBy: purchaseOrders.createdBy, createdAt: purchaseOrders.createdAt, updatedAt: purchaseOrders.updatedAt }).from(purchaseOrders).where(eq(purchaseOrders.id, po.id));
    const [cancel] = po.status === 'cancelled'
      ? await ctx.tx.select({ userId: changeLog.userId, at: changeLog.at, reason: changeLog.reason }).from(changeLog).where(and(eq(changeLog.docId, po.id), eq(changeLog.action, 'cancel'))).orderBy(desc(changeLog.at)).limit(1)
      : [];
    const users = await people(ctx, [head?.createdBy, po.heldBy, cancel?.userId]);
    const [c] = await ctx.tx.select({ timeZone: companies.timeZone }).from(companies).where(eq(companies.id, po.companyId));
    const messages = await ctx.tx.select({
      channel: outboundMessages.channel, status: outboundMessages.status, recipient: outboundMessages.recipient, cc: outboundMessages.cc, sentAt: outboundMessages.sentAt,
      lastError: outboundMessages.lastError, deliveredAt: outboundMessages.deliveredAt, readAt: outboundMessages.readAt,
    }).from(outboundMessages).where(and(eq(outboundMessages.docId, po.id), eq(outboundMessages.purpose, PO_ORDER))).orderBy(asc(outboundMessages.createdAt));
    const extras: PoExtras = {
      supplier: live as unknown as Record<string, unknown>, items: new Map<string, LineItem>(itemList.map((i) => [i.id, { ...i, specification: specs.get(i.id) }])),
      mrs: mrs.map((m) => ({ id: m.id, number: m.number, requiredBy: m.requiredBy })), rfqNumber: rfq?.number ?? null,
      jobCancelled: new Map(gone.map((g) => [g.id, { job: g.job, mr: g.mr }])),
      forJobs,
      review: review ? { id: review.id, number: review.number, status: review.status } : null,
      grns: grnRows.map((g) => ({ id: g.id, number: g.number, status: g.status })),
      openGrns: new Map(openGrns.map((r) => [r.po_line_id, { quantity: Number(r.q), numbers: r.numbers }])),
      createdBy: person(users, head?.createdBy), createdAt: head?.createdAt ?? null, updatedAt: head?.updatedAt ?? null, heldBy: person(users, po.heldBy),
      cancelled: cancel ? { by: person(users, cancel.userId), at: cancel.at, reason: cancel.reason } : null,
      overdue: overdueOf(po, stillDue(po.lines).length, localToday(c?.timeZone ?? DEFAULT_TIME_ZONE)),
      messages,
      versions: await this.pos.versions(ctx, po.id),
      // The delivery reminders (its change documents), as the current app's communicationLog delivery_reminder_*
      reminders: (await ctx.tx.select({ at: changeLog.at, userId: changeLog.userId, reason: changeLog.reason, changes: changeLog.changes }).from(changeLog)
        .where(and(eq(changeLog.docId, po.id), eq(changeLog.action, 'update'))).orderBy(asc(changeLog.at)))
        .flatMap((r) => ((r.changes as { field: string; to: unknown }[] | null) ?? []).filter((c) => c.field === 'delivery reminder').map((c) => ({
          type: /^noted:/.test(String(c.to)) ? 'delivery_reminder_noted' : 'delivery_reminder_sent', at: r.at, by: r.userId, detail: [String(c.to), r.reason].filter(Boolean).join(': '),
        }))),
      // Its files (the reader of the PO reads them: the Attachments panel's own list)
      attachments: (await ctx.tx.select({ id: storedFiles.id, fileName: storedFiles.fileName, mimeType: storedFiles.mimeType, sizeBytes: storedFiles.sizeBytes, uploadedBy: storedFiles.uploadedBy, createdAt: storedFiles.createdAt })
        .from(storedFiles).where(and(eq(storedFiles.ownerId, po.id), isNull(storedFiles.deletedAt))).orderBy(desc(storedFiles.createdAt)))
        .map((f) => ({ _id: f.id, fileName: f.fileName, mimeType: f.mimeType, size: f.sizeBytes, uploadedBy: f.uploadedBy, uploadedAt: f.createdAt })),
      amendedFrom: (await ctx.tx.execute<{ id: string; number: string | null }>(sql`
        select d.id, d.number from document_links k join documents d on d.id = k.from_id where k.to_id = ${po.id} and k.relation = 'amended_as' limit 1`)).rows[0] ?? null,
    };
    const shaped = oldPo(po as unknown as Parameters<typeof oldPo>[0], extras);
    // Waiting for its approval (an Approval Rule stopped it, owner 2026-11-17): the step and why, as its notice says
    const approval = po.status === 'pending_approval' ? await this.pos.approvalOf(ctx, po.id) : null;
    return { ...shaped, approval, approvalReason: !approval ? null : `${approval.step}${approval.steps > 1 ? ` (step ${approval.stepNo} of ${approval.steps})` : ''}, an Approval Rule for a PO of ${inr(approval.amount ?? 0)}` };
  }

  /** The PO again after an action, in the current shape */
  private async after(ctx: Ctx, poId: string) {
    return this.full(ctx, await this.pos.get(ctx, poId));
  }

  // ------------------------------------------------------------------ lists (static routes before :id)

  /** The PO list: the PO_VIEWS buttons' filter (status words, on hold), ?overdue=true, the search; as the platform list's query */
  @Get()
  @RequirePermission('purchaseOrder_read')
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    // Drafts deleted (their deletion flag) are not in the current app's lists
    const q = { ...poListQuery(oldListQuery(query), query), deleted: 'exclude' };
    const page = await read(this.db, who, async (ctx) => {
      const got = await pageOf<PlatformPoRow>(query, (p, limit) => this.lists.pos(ctx, { ...q, page: String(p), limit: String(limit) }, scopeOfAny(who, ['purchaseOrder_read']), pagingOf({ page: p, limit })) as never);
      const lines = await this.linesOf(ctx, got.data.map((r) => r.id));
      return { data: got.data.map((r) => oldPoRow(r, lines.get(r.id) ?? [])), pagination: got.pagination };
    });
    return oldOk('Purchase orders retrieved successfully', page);
  }

  /** The KPI cards and the list buttons' counts (the current app's getStats keys and views) */
  @Get('stats')
  @RequirePermission('purchaseOrder_read')
  async stats(@Auth() who: Principal) {
    const counts = await read(this.db, who, (ctx) => this.lists.poCounts(ctx, { deleted: 'exclude' }, scopeOfAny(who, ['purchaseOrder_read'])));
    return oldOk('PO statistics retrieved successfully', oldPoStats(counts));
  }

  /** POs goods can be received against (with the supplier, not on hold), soonest due first; ?supplierId; a bare array */
  @Get('dropdown-for-grn')
  @RequirePermission('purchaseOrder_read')
  async dropdownForGrn(@Auth() who: Principal, @Query('supplierId') supplierId?: string) {
    const rows = await read(this.db, who, async (ctx) => {
      const supplier = supplierId ? await platformId(ctx.tx, suppliers, supplierId, 'Supplier not found') : undefined;
      const got = await pageOf<PlatformPoRow>({ page: 1, limit: 1000 }, (p, limit) => this.lists.pos(ctx, { status: 'sent,partly_received', ...(supplier ? { supplierId: supplier } : {}), page: String(p), limit: String(limit) }, scopeOfAny(who, ['purchaseOrder_read']), pagingOf({ page: p, limit })) as never);
      const lines = await this.linesOf(ctx, got.data.map((r) => r.id));
      return got.data
        .sort((a, b) => String(a.deliveryDate ?? '9999').localeCompare(String(b.deliveryDate ?? '9999')))
        .map((r) => { const row = oldPoRow(r, lines.get(r.id) ?? []) as Record<string, unknown>; return { _id: row._id, poNumber: row.poNumber, supplier: row.supplier, expectedDeliveryDate: row.expectedDeliveryDate, items: row.items, totalAmount: row.totalAmount }; });
    });
    return oldOk('PO dropdown retrieved successfully', rows);
  }

  /**
   * A direct PO's lines for an MR (the PO form's "from MR"; the current app's purchasePricing prefillFromMr): its
   * lines approved and sent for RFQ with something left to buy (the RFQ plan's toRfq), in the item's stock unit, at
   * the item master's rate; ?itemType keeps that type's lines
   */
  @Get('prefill/:mrId')
  @RequirePermission('purchaseOrder_create')
  async prefill(@Auth() who: Principal, @Param('mrId') id: string, @Query('itemType') itemType?: string) {
    return oldOk('PO lines for the MR', await read(this.db, who, async (ctx) => {
      const mr = await this.mrs.get(ctx, await platformId(ctx.tx, materialRequisitions, id, 'Material Requisition not found'));
      assertCan(who, 'purchaseOrder_create', { companyId: mr.companyId, plantId: mr.plantId }, 'make a PO');
      if (mr.status !== 'approved') throw new CompatError(400, `${mr.number} is ${String(mr.status).replace(/_/g, ' ')}; only an approved MR can be ordered.`);
      const figures = await this.mrs.figures(ctx, mr.id);
      const master = new Map((await ctx.tx.select({ id: items.id, itemType: items.itemType, code: items.code, rate: items.rate }).from(items).where(inArray(items.id, mr.lines.map((l) => l.itemId)))).map((r) => [r.id, r]));
      const lines = mr.lines.map((l, index) => ({ l, index, toRfq: figures.find((f) => f.lineId === l.id)?.figures.toRfq ?? 0, m: master.get(l.itemId) }))
        .filter((x) => x.l.decision === 'approved' && x.l.sentForRfqAt && x.toRfq > 0 && (!itemType || x.m?.itemType === itemType))
        .map(({ l, index, toRfq, m }) => ({
          mrItemIndex: index, mrItemId: legacyId(l.id), item: legacyId(l.itemId), itemType: m?.itemType ?? null, itemName: l.itemName, itemCode: l.itemCode ?? '',
          specification: l.specification ?? '', hsnCode: l.hsnCode ?? '', unit: l.uom, unitLocked: true, conversionFactor: 1, stockUom: l.uom, quantity: toRfq, mrQty: toRfq,
          mrUnit: l.uom, rate: m?.rate === null || m?.rate === undefined ? null : Number(m.rate), rateFrom: m?.rate ? 'master' : null, lastPurchase: null,
        }));
      return {
        mr: { _id: legacyId(mr.id), requisitionNo: mr.number, jobCard: null, isReorder: mr.mrType === 'reorder', requiredDate: mr.requiredBy },
        lines,
      };
    }));
  }

  /**
   * Create PO on a waiting row of the RFQ list (owner decision 2026-10-25): { materialRequisition, itemType } → the
   * draft PO unsaved, in the current shape (PoProposalService: made in a savepoint and rolled back), with the supplier
   * proposed, why, and the fingerprint Confirm sends back
   */
  @Post('from-mr/preview')
  @HttpCode(200)
  @RequirePermission('purchaseOrder_create')
  async previewFromMr(@Auth() who: Principal, @Body() body: Body) {
    const got = await run(this.db, who, async (ctx) => {
      const input = await this.proposalInput(ctx, body);
      return draftInOldWords(() => this.proposals.preview(ctx, who, input, (inner, po) => this.full(inner, po)));
    });
    return oldOk(`Draft PO for ${got.supplierName} (${got.supplierReason}), not saved yet`, got);
  }

  /** Confirm: { materialRequisition, itemType, expected } → the draft PO; 409 when it changed since the preview (the screen shows it again) */
  @Post('from-mr')
  @RequirePermission('purchaseOrder_create')
  async createFromMr(@Auth() who: Principal, @Body() body: Body) {
    const got = await run(this.db, who, async (ctx) => {
      const input = await this.proposalInput(ctx, body);
      const made = await draftInOldWords(() => this.proposals.create(ctx, who, input));
      return { ...made, po: await this.full(ctx, made.po) };
    });
    return oldOk(`Draft PO created for ${got.supplierName} (${got.supplierReason}). It gets its PO number when submitted.`, got.po);
  }

  private async proposalInput(ctx: Ctx, body: Body) {
    const b = body || {};
    const isId = (v: unknown) => typeof v === 'string' && /^[0-9a-fA-F]{24}$|^[0-9a-f-]{36}$/i.test(v);
    if (!isId(b.materialRequisition)) throw new CompatError(400, 'Choose the material requisition');
    return {
      mrId: await platformId(ctx.tx, materialRequisitions, b.materialRequisition, 'Material Requisition not found'),
      itemType: typeof b.itemType === 'string' ? b.itemType : null,
      expected: typeof b.expected === 'string' ? b.expected : null,
    };
  }

  /** Re-order from an earlier RFQ's quote: { materialRequisition, quoteId } → the platform's PO from an earlier quote ({ mrId, quoteId }) */
  @Post('from-old-quote')
  @RequirePermission('purchaseOrder_create')
  async fromOldQuote(@Auth() who: Principal, @Body() body: Body) {
    const isId = (v: unknown) => typeof v === 'string' && /^[0-9a-fA-F]{24}$|^[0-9a-f-]{36}$/i.test(v);
    if (!isId(body?.materialRequisition) || !isId(body?.quoteId)) throw new CompatError(400, 'Choose the re-order MR and the quotation');
    const po = await run(this.db, who, async (ctx) => {
      const mrId = await platformId(ctx.tx, materialRequisitions, body.materialRequisition, 'Material Requisition not found');
      const quoteId = await platformId(ctx.tx, quotes, body.quoteId, 'Quotation not found');
      return this.full(ctx, await inOldWords(undefined, () => this.earlier.create(ctx, who, { mrId, quoteId })));
    });
    return oldOk('Draft PO created from the earlier quotation. It gets its PO number when submitted.', po);
  }

  /**
   * A direct PO (the PO form): { supplier, materialRequisition?, expectedDeliveryDate, modeOfTransport, paymentTerms,
   * discountPercent, freight / packing / other charges, remarks, items: [{ itemType, item?, itemName, quantity, unit,
   * rate, gstPercent, discountPercent, mrItemId? | mrItemIndex? }] } → the platform's direct PO (DirectPoService). A
   * line names its item master, else (with an MR) the MR line it orders, else its type and name (an item typed on a
   * PO without an MR is made in the item master, resolveItem). Without an MR it is for the default plant.
   */
  @Post()
  @RequirePermission('purchaseOrder_create')
  async create(@Auth() who: Principal, @Body() body: Body) {
    if (body?.linkedRfq) throw new CompatError(400, 'A PO for an RFQ is created with "Create purchase order" on the RFQ page, so it always matches the selected quotation.');
    if (!body?.supplier) throw new CompatError(400, 'Supplier is required');
    const lines = Array.isArray(body.items) ? (body.items as Body[]) : [];
    if (!lines.length) throw new CompatError(400, 'At least one item is required');
    const po = await run(this.db, who, async (ctx) => {
      const supplierId = await idIn(ctx.tx, suppliers, body.supplier, 'Supplier not found');
      const mrId = await optionalIdIn(ctx.tx, materialRequisitions, body.materialRequisition, 'Material Requisition not found');
      // More MRs of the same plant (report 2026-12-01 item 18): materialRequisitions [ids]; each line names its MR line
      const moreMrs = Array.isArray(body.materialRequisitions) ? await Promise.all((body.materialRequisitions as unknown[]).map((m) => idIn(ctx.tx, materialRequisitions, m, 'Material Requisition not found'))) : [];
      const mr = mrId ? await this.mrs.get(ctx, mrId) : moreMrs[0] ? await this.mrs.get(ctx, moreMrs[0]) : null;
      const out: DirectPoLineInput[] = [];
      for (const [i, l] of lines.entries()) {
        let mrLineId: string | null = null;
        if (refId(l.mrItemId)) mrLineId = await idIn(ctx.tx, mrLines, l.mrItemId, `Line ${i + 1}: the MR line was not found`);
        else if (mr && l.mrItemIndex !== undefined && l.mrItemIndex !== null && l.mrItemIndex !== '') {
          const byIndex = mr.lines[Number(l.mrItemIndex)];
          if (!byIndex) throw new CompatError(400, `"${l.itemName}" is not the item on line ${Number(l.mrItemIndex) + 1} of ${mr.number} (or that line does not exist). Pick the MR items again.`);
          mrLineId = byIndex.id;
        }
        const [mrLine] = mrLineId ? await ctx.tx.select({ itemId: mrLines.itemId }).from(mrLines).where(eq(mrLines.id, mrLineId)).limit(1) : [];
        const itemId = refId(l.item) || !mrLine ? await resolveItem(ctx, this.items, l, { create: !mr, at: `Line ${i + 1}`, madeFor: 'a PO line' }) : mrLine.itemId;
        out.push({ itemId, mrLineId, quantity: l.quantity as number, uom: (l.unit as string) || undefined, rate: l.rate as number, gstPercent: l.gstPercent as number, discountPercent: l.discountPercent as number, deliveryDate: dayOf(l.deliveryDate) ?? null });
      }
      const made = await inOldWords(undefined, async () => this.direct.create(ctx, who, {
        supplierId, mrId: mrId ?? null, mrIds: moreMrs, plantId: mr ? undefined : (await defaultOrg(ctx)).plantId, deliveryDate: dayOf(body.expectedDeliveryDate) ?? undefined,
        modeOfTransport: (body.modeOfTransport as string) || null, paymentTerms: (body.paymentTerms as string) || undefined, discountPercent: body.discountPercent as number,
        deliverToSupplierId: (await optionalIdIn(ctx.tx, suppliers, body.deliverToVendor, 'Vendor not found')) ?? null, deliverToKind: (body.deliverToKind as string) || null,
        freightCharges: body.freightCharges as number, packingCharges: body.packingCharges as number, otherCharges: body.otherCharges as number, remarks: (body.remarks as string) || null, lines: out,
      }));
      return this.full(ctx, made);
    });
    return oldOk('Purchase order created successfully', po);
  }

  // ------------------------------------------------------------------ one PO

  @Get(':id')
  @RequirePermission('purchaseOrder_read')
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Purchase order retrieved successfully', await read(this.db, who, async (ctx) => this.full(ctx, await this.owned(ctx, who, id, 'purchaseOrder_read'))));
  }

  /**
   * A draft's edits: expectedDeliveryDate, modeOfTransport, remarks, charges, a line lowered (items[] by _id, in the
   * line's unit); the quote's payment terms, discount and rates are locked there (a change is refused). Lines are not
   * added or removed on the platform (it orders what was awarded). { modeOfTransport } alone is fine (the tests' send)
   */
  @Put(':id')
  @RequirePermission('purchaseOrder_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const po = await run(this.db, who, async (ctx) => {
      const current = await this.owned(ctx, who, id, 'purchaseOrder_update');
      // Saved on an older copy than someone else's save: refused, never overwritten (the current app's #63)
      await assertFresh(ctx, 'purchase_orders', current.id, body, current.label);
      const { lines, added, removed } = changedLines(body?.items, current.lines, (raw) => current.lines.find((l) => l.id === raw.toLowerCase() || legacyId(l.id) === raw.toLowerCase())?.id);
      if (added) throw new CompatError(400, `Lines can't be added to ${current.label}: it orders what was chosen on the quotation`);
      // A line taken off a draft (Delete row): from a review, its award is open again there (Send for PO again)
      if (removed.length && current.status !== 'draft') throw new CompatError(400, `"${removed[0].itemName}" can't be removed from ${current.label}: lower its quantity, or cancel the PO`);
      const has = (k: string) => body && Object.prototype.hasOwnProperty.call(body, k) && body[k] !== undefined;
      const input: Record<string, unknown> = {};
      if (has('expectedDeliveryDate')) input.deliveryDate = dayOf(body.expectedDeliveryDate);
      if (has('modeOfTransport')) input.modeOfTransport = body.modeOfTransport || null;
      // Delivered straight to a tooling vendor (its blanks), or back to our plant
      if (has('deliverToVendor')) {
        input.deliverToSupplierId = (await optionalIdIn(ctx.tx, suppliers, body.deliverToVendor, 'Vendor not found')) ?? null;
        input.deliverToKind = input.deliverToSupplierId ? body.deliverToKind || null : null;
      }
      if (has('remarks')) input.remarks = body.remarks ?? null;
      // Blank is 0; anything else is sent as it is, so a negative or a word is refused, never made 0
      for (const k of ['freightCharges', 'packingCharges', 'otherCharges']) if (has(k)) input[k] = body[k] === '' || body[k] === null ? 0 : Number(body[k]);
      if (has('paymentTerms') && body.paymentTerms) input.paymentTerms = body.paymentTerms;
      if (has('discountPercent') && body.discountPercent !== null) input.discountPercent = Number(body.discountPercent);
      if (lines) input.lines = lines;
      if (removed.length) input.removeLineIds = removed.map((l) => l.id);
      for (const k of ['contactPerson', 'contactPhone']) if (has(k)) input[k] = typeof body[k] === 'string' ? body[k] : null;
      return this.full(ctx, await inOldWords(current, () => this.pos.update(ctx, current.id, input)));
    });
    return oldOk('Purchase order updated successfully', po);
  }

  /** Send: a draft gets its number now ({ sendVia: manual | email | whatsapp, cc }) */
  @Post(':id/send-to-vendor')
  @HttpCode(200)
  @RequirePermission('purchaseOrder_send')
  async sendToVendor(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const via = typeof body?.sendVia === 'string' && body.sendVia ? body.sendVia : 'manual';
    const po = await run(this.db, who, async (ctx) => {
      const current = await this.owned(ctx, who, id, 'purchaseOrder_read');
      await inOldWords(current, () => this.pos.send(ctx, current.id, via, who, { cc: body?.cc ?? undefined }));
      return this.after(ctx, current.id);
    });
    // An Approval Rule stopped it: it waits for its approval, not sent
    if (po.poStatus === 'pending_approval') return oldOk(`Sent for approval: ${po.approvalReason ?? 'an Approval Rule asks it'}. It goes to the supplier once approved.`, { ...po, emailResult: null, whatsappResult: null, sending: false });
    const message = via === 'manual'
      ? 'Purchase order marked as sent. Share it with the supplier.'
      : `${po.poNumber || 'Purchase order'} sent. The ${via === 'whatsapp' ? 'WhatsApp is' : 'email is'} going out now; the status shows on the page.`;
    return oldOk(message, { ...po, emailResult: null, whatsappResult: null, sending: via !== 'manual' });
  }

  @Post(':id/hold')
  @HttpCode(200)
  @RequirePermission('purchaseOrder_update')
  async hold(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const po = await run(this.db, who, async (ctx) => {
      const current = await this.owned(ctx, who, id, 'purchaseOrder_update');
      await inOldWords(current, () => this.pos.hold(ctx, current.id, String(body?.reason ?? '')));
      return this.after(ctx, current.id);
    });
    return oldOk(po.sentToVendorAt ? `${poLabelOf(po.poNumber as string | null)} is on hold; the supplier is told not to dispatch it` : `${poLabelOf(po.poNumber as string | null)} is on hold`, po);
  }

  @Post(':id/resume')
  @HttpCode(200)
  @RequirePermission('purchaseOrder_update')
  async resume(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const po = await run(this.db, who, async (ctx) => {
      const current = await this.owned(ctx, who, id, 'purchaseOrder_update');
      await inOldWords(current, () => this.pos.resume(ctx, current.id, typeof body?.note === 'string' ? body.note : undefined));
      return this.after(ctx, current.id);
    });
    return oldOk(po.sentToVendorAt ? `${poLabelOf(po.poNumber as string | null)} is resumed; the supplier is told to go ahead` : `${poLabelOf(po.poNumber as string | null)} is resumed`, po);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('purchaseOrder_update')
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const po = await run(this.db, who, async (ctx) => {
      const current = await this.owned(ctx, who, id, 'purchaseOrder_update');
      await inOldWords(current, () => this.pos.cancel(ctx, current.id, String(body?.reason ?? '').trim()));
      return this.after(ctx, current.id);
    });
    return oldOk('Purchase order cancelled', po);
  }

  /** Overdue: remind the supplier the way the PO was sent (by hand: noted in its history) */
  @Post(':id/remind-delivery')
  @HttpCode(200)
  @RequirePermission('purchaseOrder_send')
  async remindDelivery(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await run(this.db, who, async (ctx) => {
      const current = await this.owned(ctx, who, id, 'purchaseOrder_read');
      return inOldWords(current, () => this.pos.remindDelivery(ctx, who, current.id, { note: body?.note }));
    });
    const message = out.noted ? 'Noted in the PO history: remind the supplier by phone (this PO was not sent by email or WhatsApp)' : 'Supplier reminded';
    return oldOk(message, { ...out, sent: out.noted ? 0 : 1, failed: [] });
  }

  /** Email PO again ({ cc }: the last email's CC when not given); queued to go out after the commit */
  @Post(':id/resend-email')
  @HttpCode(200)
  @RequirePermission('purchaseOrder_send')
  async resendEmail(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await this.resend(who, id, 'email', body?.cc);
    return oldOk(`Purchase order emailed to ${out.to}${out.cc.length ? ` (cc: ${out.cc.join(', ')})` : ''}`, { email: out.to, cc: out.cc });
  }

  @Post(':id/resend-whatsapp')
  @HttpCode(200)
  @RequirePermission('purchaseOrder_send')
  async resendWhatsApp(@Auth() who: Principal, @Param('id') id: string) {
    // Pressed by hand while WhatsApp can't be used (not connected, the limit reached): said so, not "sent"
    const off = await read(this.db, who, (ctx) => this.outbound.whatsappOff(ctx));
    if (off) throw new CompatError(400, off);
    const out = await this.resend(who, id, 'whatsapp', undefined);
    if (out.group) return oldOk('Purchase order is going to the supplier\'s WhatsApp group', { number: '' });
    const number = String(out.to || '').replace(/\D/g, '');
    return oldOk(`Purchase order is going on WhatsApp to +${number}`, { number });
  }

  private resend(who: Principal, id: string, via: 'email' | 'whatsapp', cc: unknown) {
    return run(this.db, who, async (ctx) => {
      const current = await this.owned(ctx, who, id, 'purchaseOrder_read');
      if (via === 'whatsapp') {
        const [to] = await ctx.tx.select().from(suppliers).where(eq(suppliers.id, current.supplierId));
        const at = whatsappAddressOf(to);
        if (!at) throw new CompatError(400, `${to.name} has not agreed to WhatsApp messages`);
        if (!at.to) throw new CompatError(400, `${to.name} has no WhatsApp group or number`);
      }
      const sent = await inOldWords(current, () => this.resends.resend(ctx, who, current.id, { via, cc: cc ?? undefined }));
      const [s] = await ctx.tx.select({ email: suppliers.email, contactEmail: suppliers.contactEmail, whatsapp: suppliers.whatsappNumber, group: suppliers.whatsappGroupId, phone: suppliers.phone }).from(suppliers).where(eq(suppliers.id, current.supplierId));
      // By email: its first purchase contact (report 2026-12-01 item 13), else the address the PO was frozen with
      const to = via === 'email' ? (await supplierMailOf(ctx, current.supplierId, (current.supplierSnapshot?.email as string | undefined) ?? s?.email)).to ?? '' : s?.whatsapp ?? s?.phone ?? '';
      return { to, cc: sent.cc, group: via === 'whatsapp' && !!s?.group };
    });
  }

  /** The PO's PDF; ?version=<revision>: an earlier version as it was sent (po_versions, S5c), the current one as it is now */
  @Get(':id/pdf')
  @RequirePermission('purchaseOrder_read')
  async pdf(@Auth() who: Principal, @Param('id') id: string, @Query('version') version: string | undefined, @Res() res: Response) {
    const file = await read(this.db, who, async (ctx) => {
      const po = await this.owned(ctx, who, id, 'purchaseOrder_read');
      let revision: number | null = null;
      if (version !== undefined && version !== '') {
        if (!Number.isInteger(Number(version))) throw new CompatError(400, 'version must be a revision number');
        revision = Number(version);
      }
      try {
        return await this.pdfs.po(ctx, po.id, revision);
      } catch (e) {
        if (e instanceof DomainError) throw new CompatError(e.httpStatus, e.message);
        throw e;
      }
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.send(file.content);
  }

  /** Copy the supplier's link: { url, supplierName, phone } (a new link: only hashes are kept, the earlier ones keep working) */
  @Get(':id/supplier-link')
  @RequirePermission('purchaseOrder_update')
  async supplierLink(@Auth() who: Principal, @Param('id') id: string) {
    const data = await run(this.db, who, async (ctx) => {
      const po = await this.owned(ctx, who, id, 'purchaseOrder_update');
      const [s] = await ctx.tx.select({ phone: suppliers.phone, contactPhone: suppliers.contactPhone }).from(suppliers).where(eq(suppliers.id, po.supplierId));
      const link = await inOldWords(po, () => this.links.copyLink(ctx, po.id));
      return { url: link.url, supplierName: link.supplierName, phone: s?.contactPhone || s?.phone || '' };
    });
    return oldOk('Supplier link', data);
  }

  /**
   * Submit: the current app's step before sending (approval, auto below its threshold). The platform has no PO approval:
   * a complete draft goes to the supplier as it is (it gets its number then), so Submit changes nothing and answers the
   * draft as it stands; a PO no longer a draft is refused as the current app refuses it
   */
  @Post(':id/submit')
  @RequirePermission('purchaseOrder_update')
  @HttpCode(200)
  async submit(@Auth() who: Principal, @Param('id') id: string) {
    const po = await read(this.db, who, async (ctx) => {
      const current = await this.owned(ctx, who, id, 'purchaseOrder_update');
      if (current.status !== 'draft') throw new CompatError(400, `Only a draft PO is submitted; ${current.label} is ${String(current.status).replace(/_/g, ' ')}`);
      return this.full(ctx, current);
    });
    return oldOk('The PO is ready: Send to supplier sends it (it gets its PO number then), or has it wait for its approval first when an Approval Rule asks it', po);
  }

  /** Approve a PO an Approval Rule stopped (Approve POs, and its step's right checked by the approval workflow; never one's own PO) */
  @Post(':id/approve')
  @RequirePermission('purchaseOrder_approve')
  @HttpCode(200)
  async approve(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const po = await run(this.db, who, async (ctx) => {
      const current = await this.owned(ctx, who, id, 'purchaseOrder_read');
      await inOldWords(current, () => this.pos.decide(ctx, who, current.id, 'approve', typeof body?.comment === 'string' ? body.comment : undefined));
      return this.after(ctx, current.id);
    });
    return oldOk(po.poStatus === 'approved' ? `${po.label} is approved: send it to the supplier` : `Approved: ${po.label} waits for its next approval step`, po);
  }

  /** Reject it: { reason } → back to draft, to be corrected and sent again */
  @Post(':id/reject')
  @RequirePermission('purchaseOrder_approve')
  @HttpCode(200)
  async reject(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const reason = typeof body?.reason === 'string' ? body.reason : typeof body?.rejectionReason === 'string' ? body.rejectionReason : '';
    const po = await run(this.db, who, async (ctx) => {
      const current = await this.owned(ctx, who, id, 'purchaseOrder_read');
      await inOldWords(current, () => this.pos.decide(ctx, who, current.id, 'reject', reason));
      return this.after(ctx, current.id);
    });
    return oldOk(`${po.label} is back to draft: ${reason.trim()}`, po);
  }

  /** Revise PO: { reason } → a revision prepared on the PO (the platform's revise; sent with Send to supplier) */
  @Post(':id/revise')
  @RequirePermission('purchaseOrder_send')
  @HttpCode(200)
  async revise(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const po = await run(this.db, who, async (ctx) => {
      const current = await this.owned(ctx, who, id, 'purchaseOrder_send');
      return this.full(ctx, await inOldWords(current, () => this.pos.revise(ctx, current.id, typeof body?.reason === 'string' ? body.reason : '')));
    });
    return oldOk(`Revision ${po.revision} of ${po.poNumber} is a draft: change it, then send it to the supplier`, po);
  }

  /** Discard the revision being prepared: back to the version last sent */
  @Post(':id/discard-revision')
  @RequirePermission('purchaseOrder_update')
  @HttpCode(200)
  async discardRevision(@Auth() who: Principal, @Param('id') id: string) {
    const po = await run(this.db, who, async (ctx) => {
      const current = await this.owned(ctx, who, id, 'purchaseOrder_update');
      return this.full(ctx, await inOldWords(current, () => this.pos.discardRevision(ctx, current.id)));
    });
    return oldOk(`Revision discarded: ${po.poNumber} is as last sent`, po);
  }

  /** Close (ERPNext: Status › Close): { reason } → a sent or partly received PO stops expecting the rest */
  @Post(':id/close')
  @HttpCode(200)
  @RequirePermission('purchaseOrder_update')
  async close(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const po = await run(this.db, who, async (ctx) => {
      const current = await this.owned(ctx, who, id, 'purchaseOrder_update');
      await inOldWords(current, () => this.pos.close(ctx, current.id, String(body?.reason ?? '')));
      return this.after(ctx, current.id);
    });
    return oldOk(`${poLabelOf(po.poNumber as string | null)} is closed: the rest will not come`, po);
  }

  /**
   * Re-open (ERPNext: Status › Re-open after Close): a closed PO back to the status its figures give; { note } optional.
   * (The current app's reopen sent a declined PO again: suppliers do not decline POs on the platform)
   */
  @Post(':id/reopen')
  @HttpCode(200)
  @RequirePermission('purchaseOrder_update')
  async reopen(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const po = await run(this.db, who, async (ctx) => {
      const current = await this.owned(ctx, who, id, 'purchaseOrder_update');
      await inOldWords(current, () => this.pos.reopen(ctx, current.id, typeof body?.note === 'string' ? body.note : undefined));
      return this.after(ctx, current.id);
    });
    return oldOk(`${poLabelOf(po.poNumber as string | null)} is re-opened: what is still due is expected again`, po);
  }

  /** Close short: { lines: [{ poItemId, qty }], reason } → the platform's short close (quantities in each line's unit) */
  @Post(':id/short-close')
  @RequirePermission('purchaseOrder_update')
  @HttpCode(200)
  async shortClose(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const po = await run(this.db, who, async (ctx) => {
      const current = await this.owned(ctx, who, id, 'purchaseOrder_update');
      const lines: { lineId: string; quantity: number }[] = [];
      for (const l of Array.isArray(body?.lines) ? (body.lines as Body[]) : []) {
        lines.push({ lineId: await platformId(ctx.tx, poLines, l.poItemId, `A chosen line is not on ${current.label}. Reload and try again.`), quantity: Number(l.qty) });
      }
      return this.full(ctx, await inOldWords(current, () => this.pos.shortClose(ctx, current.id, { lines, reason: typeof body?.reason === 'string' ? body.reason : '' })));
    });
    return oldOk(`${po.poNumber ?? 'The PO'} closed short`, po);
  }

  /** Amend a cancelled PO: a new draft copied from it (the platform's amend), answered as the new one */
  @Post(':id/amend')
  @RequirePermission('purchaseOrder_create')
  async amend(@Auth() who: Principal, @Param('id') id: string) {
    const po = await run(this.db, who, async (ctx) => {
      const current = await this.owned(ctx, who, id, 'purchaseOrder_create');
      return this.full(ctx, await inOldWords(current, () => this.direct.amend(ctx, who, current.id)));
    });
    return oldOk('Amended: the new draft PO is linked to the cancelled one', po);
  }

  /** Delete a draft (?reason): kept with its deletion flag, cancelled "Deleted while a draft"; gone from the screens */
  @Delete(':id')
  @RequirePermission('purchaseOrder_update')
  async remove(@Auth() who: Principal, @Param('id') id: string, @Query('reason') reason?: string, @Body() body?: Body) {
    await run(this.db, who, async (ctx) => {
      const current = await this.owned(ctx, who, id, 'purchaseOrder_update');
      await inOldWords(current, () => this.pos.deleteDraft(ctx, current.id, reason || (typeof body?.reason === 'string' ? body.reason : undefined)));
    });
    return oldOk('Purchase order deleted successfully');
  }
}

