import { DEFAULT_TIME_ZONE } from '../../../common/local-dates';
import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query, Req, Res, UseFilters, UseInterceptors } from '@nestjs/common';
import type { Request, Response } from 'express';
import { can, Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { Ctx, DbService } from '../../../db/db.service';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { artworks, artworkVersions, categories, changeLog, clients, documents, ordersReceived, paperTypes, products, salesOrderBookings, users } from '../../../db/schema';
import { dateOf } from '../../../common/fields';
import { PendingQtyService } from '../../../modules/reports/pending-qty.service';
import { ArtworkApprovalService } from '../../../modules/artwork/artwork-approval.service';
import { AW, ArtworkInput, ArtworkService } from '../../../modules/artwork/artwork.service';
import { mailWords } from '../../../modules/artwork/domain/artwork-rules';
import { Auth, Public, RequirePermission } from '../../../modules/auth/auth.guard';
import { CategoriesService } from '../../../modules/masters/categories.service';
import { ClientsService } from '../../../modules/masters/clients.service';
import { ItemsService } from '../../../modules/masters/items.service';
import { OrderModesService } from '../../../modules/masters/order-modes.service';
import { PaperTypesService } from '../../../modules/masters/paper-types.service';
import { ProcessOptionsService } from '../../../modules/masters/process-options.service';
import { ProductsService } from '../../../modules/masters/products.service';
import { scopeOfAny } from '../../../core/authz/data-scope';
import { SOB } from '../../../modules/sales/order-flow-hooks';
import { OrdersService } from '../../../modules/sales/orders.service';
import { SobService } from '../../../modules/sales/sob.service';
import { UsersService } from '../../../modules/users/users.service';
import { FilesService } from '../../../integration/files/files.service';
import { OutboundService } from '../../../integration/messaging/outbound.service';
import { attachUploads } from '../../admin/compat-upload.controller';
import { legacyId, LEGACY_ID, platformId, UUID } from '../../compat-ids';
import { CompatController, CompatError, CompatExceptionFilter, CompatStatusInterceptor, oldOk } from '../../compat-http';
import { conditionsOn, mongoIds, oldListQuery } from '../../compat-shapes';
import { parsePaging } from '../../../common/paging';
import { oldPaging, ownedDoc, readAs, runAs, textOf, listAsked } from '../orders-shared';
import { loadMasters, reasonOf, SalesMasters } from '../sales/sales-input';
import { oldSob, PlatformSob, sobMasterIds, userRef } from '../sales/sales-shapes';
import { oldArtwork, oldPublicPage, PlatformArtwork, PublicPage } from './artwork-shapes';
import { assertFresh } from '../../compat-version';

/**
 * The job's details the approval page prints in its footer (the SOB's processes, paper, category, designer), as the
 * current app populated them: a whitelist only (no rate, no notes, no addresses), for the client's link and the preview
 */
const JOB_FIELDS = ['sobNo', 'totalQuantity', 'gsm', 'sizeInMm', 'processSide', 'pesting', 'emboss', 'dieCut', 'dieCutEmboss', 'cutting', 'folding', 'binding',
  'backToBackPesting', 'windowPesting', 'printingFrontSide', 'printingBackSide', 'frontCoating', 'backCoating', 'frontLamination', 'backLamination',
  'foilsFrontSide', 'foilsFrontSideDetails', 'foilsBackSide', 'foilsBackSideDetails', 'spotUvFrontSide', 'spotUvBackSide'];
export const jobDetailsOf = async (ctx: Ctx, sobsService: SobService, masters: SalesMasters, sobId: string | undefined, designerId: string | null | undefined) => {
  if (!sobId) return {};
  const [sob] = await sobsService.getMany(ctx, [sobId]) as unknown as PlatformSob[];
  if (!sob) return {};
  const wanted = [sobMasterIds(sob)];
  if (designerId) wanted[0].users.push(designerId);
  const m = await loadMasters(ctx, masters, wanted);
  const old = oldSob(sob, m) as unknown as Record<string, unknown>;
  const job: Record<string, unknown> = Object.fromEntries(JOB_FIELDS.filter((k) => old[k] !== undefined).map((k) => [k, old[k]]));
  const categoryId = sob.order.categoryId;
  const [cat] = categoryId ? await ctx.tx.select({ id: categories.id, name: categories.name, processForm: categories.processForm, sizeDimensions: categories.sizeDimensions }).from(categories).where(eq(categories.id, categoryId)).limit(1) : [];
  const category = cat ? { _id: cat.id, name: cat.name, categoryName: cat.name, processForm: cat.processForm, sizeDimensions: cat.sizeDimensions } : null;
  const paper = sob.order.paperTypeId ? m.paperTypes.get(sob.order.paperTypeId) : undefined;
  const paperType = paper ? { _id: paper.id, name: paper.name, paperName: paper.name } : null;
  const designer = designerId ? m.users.get(designerId) : undefined;
  Object.assign(job, { _id: sob.id, category, paperType });
  return { salesOrderBookingId: job, salesOrderBooking: job, sobNo: job.sobNo, category, paperType, designerName: designer ? { _id: designer.id, name: designer.name } : null };
};

const RIGHT = 'artWork';
const REVERT = 'artWork_revert';
const LOCK = 'artWork_lock';
const CHANGE = 'artWork_change';
const CHANGE_APPROVE = 'artWork_changeApprove';
/** The Job Sheet form's artwork picker: any one of these, as the current app's route */
export const PICKER_READERS = ['artWork_read', 'jobSheetPreparation_read', 'jobSheetPreparation_create', 'jobSheetPreparation_update'];
const NOT_FOUND = 'ArtWork not found';
/** The picker's Sales Order Status filter: every live order is To Deliver; by its delivery so far, Not or Partly Delivered */
const SO_STATUSES = ['To Deliver', 'Not Delivered', 'Partly Delivered'];
type Body = Record<string, unknown>;
const blank = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && !v.trim());
const refOf = (v: unknown): unknown => (v && typeof v === 'object' && !Array.isArray(v) ? ((v as Body)._id ?? (v as Body).id) : v);
const isId = (v: unknown) => typeof v === 'string' && (LEGACY_ID.test(v) || UUID.test(v));
const emptyPage = (p: { page: number; limit: number }) => ({ data: [], pagination: { total: 0, page: p.page, limit: p.limit, totalPages: 0, hasNextPage: false, hasPrevPage: p.page > 1 } });
/** A whole page of ArtWorks this long or shorter is answered with whole documents; longer ones (the dashboard's counts) with list rows */
const DETAILED = 100;
/** The Job Sheet picker reads the open ArtWorks this many at a time */
const PICKER_CHUNK = 1000;

const STATUS_WORDS: Record<string, string[]> = {
  pending: ['pending'], approval_pending: ['approval_pending'], approved: ['approved'], complete: ['approved'], completed: ['approved'],
  correction_required: ['correction_required'], need_correction: ['correction_required'], rejected: ['rejected'], cancelled: ['cancelled'], deleted: ['cancelled'],
};
const ALL = ['pending', 'approval_pending', 'approved', 'correction_required', 'rejected', 'cancelled'];

/** A day as the platform keeps a revision's date ('YYYY-MM-DD'), from the current form's instant */
const dayOf = (v: unknown): string => {
  const s = typeof v === 'string' ? v.trim() : v instanceof Date ? v.toISOString() : '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s || Date.now());
  return (Number.isNaN(d.getTime()) ? new Date() : d).toLocaleDateString('en-CA', { timeZone: DEFAULT_TIME_ZONE });
};

/**
 * ArtWork, as the current app's /admin/art-work (main:backend/modules/production): the list, a new one for an SOB whose
 * ArtWork was cancelled, the ArtWork (also by its SOB), its edit (PUT and PATCH: the details, an approval without the
 * client, the list's Cancel), send the link, reminders, cancel the approval (withdraw the link / revert an approval),
 * the design-number check. On the platform's ArtworkService, its rights (artWork_*, artWork_revert) and plant check.
 */
@CompatController('art-work')
export class CompatArtworkController {
  private readonly masters: SalesMasters;

  constructor(
    private readonly db: DbService,
    private readonly docs: DocumentService,
    private readonly artworks: ArtworkService,
    private readonly sobs: SobService,
    private readonly pending: PendingQtyService,
    private readonly files: FilesService,
    private readonly outbound: OutboundService,
    private readonly approvals: ArtworkApprovalService,
    private readonly orders: OrdersService,
    clients: ClientsService, products: ProductsService, categories: CategoriesService, paperTypes: PaperTypesService,
    orderModes: OrderModesService, options: ProcessOptionsService, items: ItemsService, usersService: UsersService,
  ) {
    this.masters = { clients, products, categories, paperTypes, orderModes, options, items, users: usersService };
  }

  /**
   * The Artwork Number typed on the ArtWork form (or with Send to Client) is its order's design number, as the SOB's edit
   * saves it: upper-cased, on the order, with the order's own rules (at most 20, not another product's, the order still
   * open to edits). Blank or the same: nothing. Returns whether it changes
   */
  private async artworkNumberOf(ctx: Ctx, artworkId: string, value: unknown): Promise<{ orderId: string; number: string } | null> {
    if (typeof value !== 'string' || !value.trim()) return null;
    const number = value.trim().toUpperCase();
    const a = await this.artworks.get(ctx, artworkId);
    return number === (a.order.artworkNumber ?? '') ? null : { orderId: a.order.id, number };
  }

  private async saveArtworkNumber(ctx: Ctx, change: { orderId: string; number: string } | null) {
    if (change) await this.orders.update(ctx, change.orderId, { artworkNumber: change.number });
  }

  private async doc(ctx: Ctx, id: string) {
    const [doc] = await this.docsOf(ctx, [id]);
    if (!doc) throw new CompatError(404, NOT_FOUND);
    return doc;
  }

  /** Whole ArtWorks (in the order of `ids`), read once for a whole page: the ArtWorks, their SOBs, the masters they name and their products' UPS */
  private async docsOf(ctx: Ctx, ids: string[]) {
    const list = await this.artworks.getMany(ctx, ids) as unknown as PlatformArtwork[];
    const sobs = await this.sobs.getMany(ctx, list.map((a) => a.sobId)) as unknown as PlatformSob[];
    const wanted = sobs.map(sobMasterIds);
    // The approval cancellations (the form's Approval Cancellation Logs): each withdraw of a link, revert of an
    // approval and Order Cancel (ArtworkService.cancelForOrder), from the ArtWork's change log, with who did it and why
    const cancels = list.length ? await ctx.tx.select({ id: changeLog.id, docId: changeLog.docId, changes: changeLog.changes, reason: changeLog.reason, userId: changeLog.userId, at: changeLog.at })
      .from(changeLog).where(and(inArray(changeLog.docId, list.map((a) => a.id)), sql`${changeLog.meta}->>'action' in ('withdraw', 'revert', 'order_cancel')`)).orderBy(changeLog.seq) : [];
    // Who made each ArtWork is named too, and who cancelled an approval
    wanted[0]?.users.push(...list.flatMap((a) => [a.createdBy, a.lockedBy]).filter((u): u is string => !!u), ...cancels.map((c) => c.userId).filter((u): u is string => !!u));
    const m = await loadMasters(ctx, this.masters, wanted);
    // The UPS its product usually prints (owner 2026-11-17): the Job Sheet row starts with it
    const productIds = [...new Set(list.map((a) => a.order.productId).filter((p): p is string => !!p))];
    const ups = new Map((productIds.length ? await ctx.tx.select({ id: products.id, ups: products.ups }).from(products).where(inArray(products.id, productIds)) : []).map((p) => [p.id, p.ups]));
    return list.flatMap((a) => {
      const sob = sobs.find((s) => s.id === a.sobId);
      if (!sob) return [];
      const old = oldArtwork(a, oldSob(sob, m));
      const cancellationLogs = cancels.filter((c) => c.docId === a.id).map((c) => {
        const status = ((c.changes ?? []) as { field: string; from: unknown; to: unknown }[]).find((x) => x.field === 'status' || x.field === 'approvalCancelled');
        // The modal sends "<reason>" or "<reason>: <what was typed>"
        const text = c.reason ?? '';
        const cut = text.indexOf(': ');
        return {
          _id: c.id, cancelledAt: c.at, cancelledBy: userRef(m, c.userId), previousStatus: status?.from ?? null, newStatus: status?.to ?? null,
          reasons: text ? [cut > 0 ? text.slice(0, cut) : text] : [], otherReason: cut > 0 ? text.slice(cut + 2) : '',
        };
      });
      // Cancelled until a version is sent again after the last cancellation
      const lastCancel = cancellationLogs.at(-1)?.cancelledAt;
      const lastSent = a.versions.at(-1)?.createdAt;
      const isApprovalCancelled = !!lastCancel && (!lastSent || new Date(lastSent as Date | string) < new Date(lastCancel));
      return [{
        ...old, reminderLogs: old.reminders, cancellationLogs, isApprovalCancelled,
        ups: (a.order.productId ? ups.get(a.order.productId) : null) ?? null, createdBy: userRef(m, a.createdBy),
        // Rev3 §01 step 05: locked for production (who, when, the evidence); approved by us, Lock asks for a link to the evidence
        lock: a.lockedAt ? { at: a.lockedAt, by: a.lockedBy ? userRef(m, a.lockedBy) : null, evidence: a.lockEvidence, note: a.lockNote, atCutover: !a.lockedBy } : null,
        lockNeedsEvidence: !a.versions.find((v) => v.id === a.approvedVersionId)?.decision?.viaLink,
      }];
    });
  }

  /** The current form's details as the platform's (only what is sent) */
  private async inputOf(ctx: Ctx, body: Body): Promise<ArtworkInput> {
    const input: ArtworkInput = {};
    if (body.clientArtWorkNumber !== undefined) input.clientArtworkNumber = blank(body.clientArtWorkNumber) ? null : String(body.clientArtWorkNumber);
    if (body.nvz !== undefined) input.nvz = Array.isArray(body.nvz) ? body.nvz.map(String) : blank(body.nvz) ? [] : [String(body.nvz)];
    if (body.otherNvz !== undefined) input.otherNvz = blank(body.otherNvz) ? null : String(body.otherNvz);
    if (body.extraNotes !== undefined) input.extraNotes = blank(body.extraNotes) ? null : String(body.extraNotes);
    if (body.comment !== undefined) input.comment = blank(body.comment) ? null : String(body.comment);
    const send = (body.sendForApproval ?? null) as Body | null;
    if (send && send.email !== undefined) input.artworkEmail = blank(send.email) ? null : String(send.email);
    if (send && Array.isArray(send.viewerEmails)) input.viewerEmails = send.viewerEmails.map(String).filter((e) => e.trim());
    if (send && send.designerName !== undefined) input.designerId = isId(refOf(send.designerName)) ? await platformId(ctx.tx, users, refOf(send.designerName), 'Designer not found') : null;
    const info = ((body.correctionInformation ?? null) as Body | null)?.information;
    if (Array.isArray(info)) {
      const revisions = [];
      for (const r of info as Body[]) {
        revisions.push({
          date: dayOf(r.date), designerId: isId(refOf(r.designerName)) ? await platformId(ctx.tx, users, refOf(r.designerName), 'Designer not found') : null,
          revisionNo: Number(r.revisionNo ?? 0), reason: blank(r.reason) ? null : String(r.reason), otherReason: blank(r.otherReason) ? null : String(r.otherReason),
        });
      }
      input.correctionRevisions = revisions;
    }
    const reason = reasonOf(body);
    if (reason) input.reason = reason;
    return input;
  }

  @Get()
  @RequirePermission(`${RIGHT}_read`)
  async list(@Auth() who: Principal, @Query() query: Body) {
    const paging = oldPaging(query);
    const page = await readAs(this.db, who, async (ctx) => {
      const q = oldListQuery(query);
      // A given set (the Job Sheet form's filter={_id:{$in:[…]}}): those ArtWorks, in that order
      const only = conditionsOn(q.filter, '_id');
      const ids = (only.eq !== undefined ? [only.eq] : only.in ?? []).map((v) => String(refOf(v))).filter(isId);
      if (ids.length) {
        const readable: string[] = [];
        for (const v of ids) {
          const id = await platformId(ctx.tx, artworks, v).catch(() => null);
          if (id) { try { readable.push(await ownedDoc(this.docs, ctx, who, id, AW, `${RIGHT}_read`, NOT_FOUND)); } catch { /* not readable */ } }
        }
        // The readable ones, read whole in one go
        const out = await this.docsOf(ctx, readable);
        return { data: out, pagination: { total: out.length, page: 1, limit: Math.max(out.length, 1), totalPages: out.length ? 1 : 0, hasNextPage: false, hasPrevPage: false } };
      }
      const ask: Body = {};
      if (q.search) ask.q = q.search;
      for (const [field, key, table] of [
        ['client', 'clientId', clients], ['product', 'productId', products], ['salesOrderBookingId', 'sobId', salesOrderBookings],
        // The list's Category and Paper Type filters (their orders')
        ['category', 'categoryId', categories], ['paperType', 'paperTypeId', paperTypes],
      ] as const) {
        const c = conditionsOn(q.filter, field);
        const vals = (c.eq !== undefined ? [c.eq] : c.in ?? []).map((v) => String(refOf(v))).filter(isId);
        if (!vals.length) continue;
        const found: string[] = [];
        for (const v of vals) { const id = await platformId(ctx.tx, table, v).catch(() => null); if (id) found.push(id); }
        if (!found.length) return emptyPage(paging);
        ask[key] = found.join(',');
      }
      const st = conditionsOn(q.filter, 'artWorkStatus');
      const read = (vs: unknown[]) => [...new Set(vs.flatMap((v) => STATUS_WORDS[String(v).trim().toLowerCase()] ?? []))];
      let statuses: string[] | null = st.eq !== undefined ? read([st.eq]) : st.in ? read(st.in) : null;
      if (st.nin) { const not = read(st.nin); statuses = (statuses ?? ALL).filter((s) => !not.includes(s)); }
      const top = textOf(query.status).trim().toLowerCase();
      const rec = conditionsOn(q.filter, 'status');
      const cancelledOnly = ['deleted', '2', '3'].includes(top) || (rec.eq !== undefined && Number(rec.eq) !== 1);
      const liveOnly = top === '1' || (rec.eq !== undefined && Number(rec.eq) === 1);
      if (cancelledOnly) statuses = ['cancelled'];
      else if (liveOnly) statuses = (statuses ?? ALL).filter((s) => s !== 'cancelled');
      if (statuses && !statuses.length) return emptyPage(paging);
      if (statuses) ask.status = statuses.join(',');
      const got = await this.artworks.list(ctx, ask, scopeOfAny(who, [`${RIGHT}_read`]), paging);
      // Whole ArtWorks for the screens' pages (one read for the page); list rows for longer ones
      const data = got.data.length <= DETAILED
        ? await this.docsOf(ctx, got.data.map((r) => r.id))
        : got.data.map((r) => ({
          id: r.id, artWorkNo: r.number, sobNo: r.sobNumber, artWorkNumber: r.artworkNumber ?? '', clientArtWorkNumber: r.clientArtworkNumber ?? '',
          client: { clientName: r.clientName }, product: { productName: r.productName }, category: { name: r.categoryName }, totalQuantity: r.quantity,
          currentVersion: r.currentVersion, artWorkStatus: r.status, status: r.status === 'cancelled' ? 3 : 1, createdAt: r.createdAt,
        }));
      return { data, pagination: got.pagination };
    });
    return oldOk('ArtWorks fetched successfully', mongoIds(page));
  }

  /** A new ArtWork for a completed SOB whose earlier one was cancelled (salesOrderBookingId) */
  @Post()
  @RequirePermission(`${RIGHT}_create`)
  async create(@Auth() who: Principal, @Body() body: Body) {
    const doc = await runAs(this.db, who, async (ctx) => {
      const ref = refOf(body?.salesOrderBookingId ?? body?.sobId);
      if (blank(ref)) throw new CompatError(400, 'An ArtWork is made for its SOB (salesOrderBookingId)');
      const sobId = await ownedDoc(this.docs, ctx, who, ref, SOB, `${RIGHT}_create`, 'Sales Order Booking not found');
      const made = await this.artworks.create(ctx, sobId);
      const input = await this.inputOf(ctx, body || {});
      if (Object.keys(input).some((k) => k !== 'reason')) await this.artworks.update(ctx, made.id, input);
      return this.doc(ctx, made.id);
    });
    return oldOk('ArtWork created successfully', mongoIds(doc));
  }

  /**
   * The Job Sheet form's artwork picker (ArtworkSelectionModal): the ArtWorks not cancelled with something still to
   * plan (the Pending Qty report's figures: per order, or per batch for an order in batches), by their orders'
   * categories / paper types and the search; the ones already chosen (selectedArtworkIds) first and always shown. Each
   * row is the ArtWork with calculatedPendingQty, its batches with theirs; pages of at most 100, as the current app
   */
  /**
   * The ArtWork list's rows, slim (owner 2026-11-09): number, client, product (a repeat said), version, SOB, status, and
   * since when it is with the client; the same search, status (several, comma-separated), plant scope and right as the
   * platform's list. The counts per status come from /counts
   */
  @Get('rows')
  @RequirePermission(`${RIGHT}_read`)
  async rows(@Auth() who: Principal, @Query() query: Body) {
    const paging = parsePaging({ page: query.page as string | undefined, limit: query.limit as string | undefined });
    const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
    // The ArtWork report's days too (fromDate, toDate: the days they were made on)
    const got = await readAs(this.db, who, async (ctx) => this.artworks.list(ctx, {
      ...await listAsked(ctx, query), status: text(query.status), fromDate: text(query.fromDate), toDate: text(query.toDate),
    }, scopeOfAny(who, [`${RIGHT}_read`]), paging));
    return oldOk('ArtWorks', mongoIds(got));
  }

  /** The ArtWork list's counts per status, for its tabs */
  @Get('counts')
  @RequirePermission(`${RIGHT}_read`)
  async counts(@Auth() who: Principal, @Query() query: Body) {
    return oldOk('ArtWork counts', await readAs(this.db, who, async (ctx) => this.artworks.counts(ctx, { ...await listAsked(ctx, query), sort: undefined }, scopeOfAny(who, [`${RIGHT}_read`]))));
  }

  @Get('batches-for-job-sheet')
  @RequirePermission(PICKER_READERS)
  async batchesForJobSheet(@Auth() who: Principal, @Query() query: Body) {
    const page = Math.max(1, Math.floor(Number(textOf(query.page)) || 1));
    const limit = Math.min(100, Math.max(1, Math.floor(Number(textOf(query.limit)) || 10)));
    const words = (v: unknown) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : []).map((x) => String(x).trim()).filter(Boolean);
    const out = await readAs(this.db, who, async (ctx) => {
      const idsIn = async (table: Parameters<typeof platformId>[1], values: string[]) => {
        const found: string[] = [];
        for (const v of values) { const id = await platformId(ctx.tx, table, v).catch(() => null); if (id) found.push(id); }
        return found;
      };
      const cats = await idsIn(categories, words(query.categoryIds));
      const pts = await idsIn(paperTypes, words(query.paperTypeIds));
      const selected = await idsIn(artworks, words(query.selectedArtworkIds));
      const search = textOf(query.search).trim();
      const scope = scopeOfAny(who, PICKER_READERS);
      // Every open ArtWork of the categories asked (read a page at a time, so none is left out); what is left to plan
      // is the Pending Qty report's, worked out per order below
      const ask = { status: 'pending,approval_pending,approved,correction_required,rejected', ...(search ? { q: search } : {}), ...(cats.length ? { categoryId: cats.join(',') } : {}) };
      const open: Awaited<ReturnType<ArtworkService['list']>>['data'] = [];
      for (let p = 1; ; p++) {
        const chunk = await this.artworks.list(ctx, ask, scope, { page: p, limit: PICKER_CHUNK, offset: (p - 1) * PICKER_CHUNK });
        open.push(...chunk.data);
        if (chunk.data.length < PICKER_CHUNK) break;
      }
      const orderIds = [...new Set(open.map((r) => r.orderId))];
      // ERPNext's Get Sales Orders filters (Production Plan › Filters): Item Code, Customer, Sales Order Status, From / To
      // Date (the order's date), From / To Delivery Date (its date + its days to deliver)
      const getSo = {
        customer: textOf(query.customer) ? await platformId(ctx.tx, clients, textOf(query.customer), 'Customer not found') : null,
        product: textOf(query.itemCode) ? await platformId(ctx.tx, products, textOf(query.itemCode), 'Item Code not found') : null,
        status: textOf(query.salesOrderStatus).trim(),
        from: dateOf(textOf(query.fromDate) || null, 'From Date'), to: dateOf(textOf(query.toDate) || null, 'To Date'),
        fromDelivery: dateOf(textOf(query.fromDeliveryDate) || null, 'From Delivery Date'), toDelivery: dateOf(textOf(query.toDeliveryDate) || null, 'To Delivery Date'),
      };
      if (getSo.status && !SO_STATUSES.includes(getSo.status)) throw new CompatError(400, `Sales Order Status is one of: ${SO_STATUSES.join(', ')}`);
      const heads = new Map((orderIds.length
        ? await ctx.tx.select({
          id: ordersReceived.id, paperTypeId: ordersReceived.paperTypeId, clientId: ordersReceived.clientId, productId: ordersReceived.productId, orderDate: ordersReceived.orderDate,
          deliveryDate: sql<string>`to_char(${ordersReceived.orderDate} + ${ordersReceived.etcDays}, 'YYYY-MM-DD')`, perDelivered: ordersReceived.perDelivered, heldAt: ordersReceived.heldAt, status: documents.status,
        }).from(ordersReceived).innerJoin(documents, eq(documents.id, ordersReceived.id)).where(inArray(ordersReceived.id, orderIds))
        : []).map((h) => [h.id, h]));
      const soStatusOf = (h: { perDelivered: string }) => (Number(h.perDelivered) > 0 ? 'Partly Delivered' : 'Not Delivered');
      const getSoKeeps = (h: (typeof heads extends Map<string, infer H> ? H : never) | undefined) => {
        if (!h) return true;
        // Live orders only (ERPNext: not Stopped or Closed); on hold, ours refuses a new Job Sheet, so it isn't offered
        if (h.status === 'cancelled' || h.status === 'closed' || h.heldAt) return false;
        if (getSo.customer && h.clientId !== getSo.customer) return false;
        if (getSo.product && h.productId !== getSo.product) return false;
        if (getSo.from && h.orderDate < getSo.from) return false;
        if (getSo.to && h.orderDate > getSo.to) return false;
        if (getSo.fromDelivery && h.deliveryDate < getSo.fromDelivery) return false;
        if (getSo.toDelivery && h.deliveryDate > getSo.toDelivery) return false;
        return !getSo.status || getSo.status === 'To Deliver' || soStatusOf(h) === getSo.status;
      };
      const lines = new Map<string, Awaited<ReturnType<PendingQtyService['stillToPlanByLine']>>>();
      for (const l of await this.pending.stillToPlanByLine(ctx, orderIds)) lines.set(l.orderId, [...(lines.get(l.orderId) ?? []), l]);
      const rows = open
        .filter((r) => {
          const h = heads.get(r.orderId);
          // An order with no paper type is never hidden: it would have no way onto a Job Sheet
          return (!pts.length || !h?.paperTypeId || pts.includes(h.paperTypeId)) && (selected.includes(r.id) || getSoKeeps(h));
        })
        .map((r) => {
          const ls = lines.get(r.orderId) ?? [];
          return { id: r.id, ls, left: ls.reduce((t, l) => t + l.left, 0), chosen: selected.includes(r.id) };
        })
        .filter((x) => x.left > 0 || x.chosen)
        .sort((a, b) => Number(b.chosen) - Number(a.chosen));
      const data = [];
      const shown = rows.slice((page - 1) * limit, page * limit);
      const docs = await this.docsOf(ctx, shown.map((x) => x.id));
      for (const x of shown) {
        const doc = docs.find((d) => d.id === x.id);
        if (!doc) continue;
        const batches = (doc.batches as Body[]).map((b) => ({ ...b, batchId: b._id, calculatedPendingQty: x.ls.find((l) => l.batchId === b._id)?.left ?? 0 }));
        const h = heads.get(open.find((o) => o.id === x.id)?.orderId ?? '');
        // ERPNext's Sales Orders columns: Sales Order Date, Delivery Date and its delivery status
        data.push({ ...doc, batches, pendingQty: x.left, calculatedPendingQty: x.left, salesOrderDate: h?.orderDate ?? null, deliveryDate: h?.deliveryDate ?? null, salesOrderStatus: h ? soStatusOf(h) : null });
      }
      const total = rows.length;
      return { data, pagination: { total, page, limit, totalPages: Math.ceil(total / limit), hasNextPage: page * limit < total, hasPrevPage: page > 1 } };
    });
    return oldOk('ArtWork batches fetched successfully', mongoIds(out));
  }

  /** Is this design number another order's? (the current form's check while typing): another order with it, not cancelled */
  @Get('check-number-exists')
  @RequirePermission(`${RIGHT}_read`)
  async checkNumber(@Auth() who: Principal, @Query() query: Body) {
    const exists = await readAs(this.db, who, async (ctx) => {
      const number = textOf(query.artWorkNumber).trim();
      if (!number || textOf(query.isRepeat) === 'true') return false;
      // Every order with that number exactly (not only a page of a search, nor only the user's plants): given the ArtWork
      // (excludeId, as its form always sends), the other orders of its company; without it, every order of the tenant
      const except = isId(textOf(query.excludeId)) ? await platformId(ctx.tx, artworks, textOf(query.excludeId)).catch(() => null) : null;
      const [own] = except ? await ctx.tx.select({ orderId: artworks.orderId, companyId: artworks.companyId }).from(artworks).where(eq(artworks.id, except)).limit(1) : [];
      const [hit] = await ctx.tx.select({ id: ordersReceived.id }).from(ordersReceived).innerJoin(documents, eq(documents.id, ordersReceived.id))
        .where(and(
          sql`upper(trim(${ordersReceived.artworkNumber})) = ${number.toUpperCase()}`, ne(documents.status, 'cancelled'),
          own ? and(ne(ordersReceived.id, own.orderId), eq(ordersReceived.companyId, own.companyId)) : undefined,
        )).limit(1);
      return !!hit;
    });
    return oldOk('ArtWork number check completed', { exists });
  }

  /** The SOB's ArtWork (its open one; null: none) */
  @Get('by-sob/:sobId')
  @RequirePermission(`${RIGHT}_read`)
  async bySob(@Auth() who: Principal, @Param('sobId') sobId: string) {
    const doc = await readAs(this.db, who, async (ctx) => {
      const id = await platformId(ctx.tx, salesOrderBookings, sobId, 'Sales Order Booking not found');
      await ownedDoc(this.docs, ctx, who, id, SOB, `${RIGHT}_read`, 'Sales Order Booking not found');
      const open = await this.artworks.openOfSob(ctx, id);
      return open ? this.doc(ctx, open.id) : null;
    });
    return oldOk('ArtWork fetched successfully', mongoIds(doc));
  }

  @Get(':id')
  @RequirePermission(`${RIGHT}_read`)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    const doc = await readAs(this.db, who, async (ctx) => this.doc(ctx, await ownedDoc(this.docs, ctx, who, id, AW, `${RIGHT}_read`, NOT_FOUND)));
    return oldOk('ArtWork fetched successfully', mongoIds(doc));
  }

  @Put(':id')
  @RequirePermission(`${RIGHT}_update`)
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return this.edit(who, id, body || {});
  }

  @Patch(':id')
  @RequirePermission(`${RIGHT}_update`)
  async patch(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return this.edit(who, id, body || {});
  }

  /**
   * The list's Cancel (status 3: artWork_delete), the details, then an approval by us without the client (artWorkStatus
   * approved / complete or markAsFinalRevision, with no link to send): the platform's approve-internal, with the final
   * design sent (sendForApproval's links and pages, artworkImage)
   */
  private async edit(who: Principal, id: string, body: Body) {
    const cancel = Number(body.status) === 3 || Number(body.status) === 2;
    const restore = body.isRevoked === true || body.isRevoked === 'true';
    const doc = await runAs(this.db, who, async (ctx) => {
      const uuid = cancel || restore ? await ownedDoc(this.docs, ctx, who, id, AW, `${RIGHT}_delete`, NOT_FOUND) : await ownedDoc(this.docs, ctx, who, id, AW, `${RIGHT}_update`, NOT_FOUND);
      await assertFresh(ctx, 'artworks', uuid, body, 'This ArtWork');
      if (cancel) {
        await this.artworks.cancel(ctx, uuid, reasonOf(body) ?? '');
        return this.doc(ctx, uuid);
      }
      // The Cancelled Records' Restore (its artWorkStatus sent is the one it had: the platform's own is used)
      if (restore) {
        await this.artworks.restore(ctx, uuid, reasonOf(body));
        return this.doc(ctx, uuid);
      }
      const input = await this.inputOf(ctx, body);
      const numberChange = await this.artworkNumberOf(ctx, uuid, body.artWorkNumber);
      if (Object.keys(input).some((k) => k !== 'reason') || numberChange) {
        // Owner 2026-11-21: what a role's name used to allow is a right the server checks too
        const current = await this.artworks.get(ctx, uuid);
        if (current.status === 'approved' && !can(who, 'completedOrder_edit')) {
          throw new CompatError(403, `${current.number} is approved: it is changed by who may change completed ArtWorks (completedOrder_edit)`);
        }
        if (input.designerId && input.designerId !== who.userId && input.designerId !== current.designerId && !can(who, 'designer_chooseAny')) {
          throw new CompatError(403, 'You may name only yourself as the designer (designer_chooseAny)');
        }
        await this.saveArtworkNumber(ctx, numberChange);
        if (Object.keys(input).some((k) => k !== 'reason')) await this.artworks.update(ctx, uuid, input);
      }
      const send = (body.sendForApproval ?? {}) as Body;
      const correction = (body.correctionInformation ?? {}) as Body;
      const wanted = textOf(body.artWorkStatus).trim().toLowerCase();
      const approveNow = (['approved', 'complete', 'completed'].includes(wanted) || correction.markAsFinalRevision === true) && textOf(send.status).toLowerCase() !== 'yes';
      const now = (await this.artworks.get(ctx, uuid)).status;
      if (approveNow && now !== 'approved') {
        const links = Array.isArray(send.googleDriveLinks) ? send.googleDriveLinks : blank(send.googleDriveLink) ? [] : [send.googleDriveLink];
        await attachUploads(this.files, ctx, who, uuid, body.artworkImage);
        await this.artworks.approveInternal(ctx, uuid, {
          driveLinks: links, pages: Array.isArray(send.artworkPages) ? send.artworkPages : [], imageUrl: blank(body.artworkImage) ? null : body.artworkImage,
          note: reasonOf(body) ?? null,
          // The Date & Time typed for the approval (the form's sendForApproval.dateAndTime), else Received Approval Date
          approvedAt: [send.dateAndTime, send.date, correction.receivedApprovalDate].find((v) => !blank(v)) ?? null,
        });
      }
      return this.doc(ctx, uuid);
    });
    return oldOk(cancel ? 'ArtWork deleted successfully' : 'ArtWork updated successfully', mongoIds(doc));
  }

  /**
   * The form's View of a version (the current app's /admin/production/art-work/preview/:id): the client's page as it
   * was for that entry, read only, with the job's details. Read by who may read ArtWorks; no link token is needed
   */
  @Get(':id/preview')
  @RequirePermission(`${RIGHT}_read`)
  async preview(@Auth() who: Principal, @Param('id') id: string, @Query() query: Body) {
    const page = await readAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, AW, `${RIGHT}_read`, NOT_FOUND);
      const asked = textOf(query.entryId).trim();
      const entryId = asked ? await platformId(ctx.tx, artworkVersions, asked, 'That version of the ArtWork was not found') : null;
      const data = await this.approvals.preview(ctx, uuid, entryId) as unknown as PublicPage & { sobId?: string; designerId?: string | null };
      const job = await jobDetailsOf(ctx, this.sobs, this.masters, data.sobId, data.designerId);
      return { ...oldPublicPage(legacyId(uuid), data, ''), ...job, isReadOnlyLink: true, previewEntryNo: data.link.entryNo };
    });
    return oldOk('ArtWork fetched successfully', mongoIds(page));
  }

  /** The prepress checks of the design being prepared, and the revision in use */
  @Get(':id/prepress')
  @RequirePermission(`${RIGHT}_read`)
  async prepress(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Prepress checks', mongoIds(await readAs(this.db, who, async (ctx) => this.artworks.prepress(ctx, await ownedDoc(this.docs, ctx, who, id, AW, `${RIGHT}_read`, NOT_FOUND)))));
  }

  /** Lock { evidence?, note? }: the approved ArtWork locked for production (artWork_lock; Rev3 §01 step 05) */
  @Post(':id/lock')
  @RequirePermission(LOCK)
  @HttpCode(200)
  async lock(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const doc = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, AW, LOCK, NOT_FOUND);
      await this.artworks.lock(ctx, uuid, { evidence: blank(body?.evidence) ? undefined : body.evidence, note: blank(body?.note) ? undefined : body.note });
      return this.doc(ctx, uuid);
    });
    return oldOk('ArtWork locked', mongoIds(doc));
  }

  /**
   * A repeat order (Rev3 §01): the ArtWork approved and locked before under its design number, what changed since
   * (what the design depends on, and the rest) and why it can't be confirmed as that design now (null: it can)
   */
  @Get(':id/repeat')
  @RequirePermission(`${RIGHT}_read`)
  async repeat(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Repeat order', mongoIds(await readAs(this.db, who, async (ctx) => this.artworks.repeatOf(ctx, await ownedDoc(this.docs, ctx, who, id, AW, `${RIGHT}_read`, NOT_FOUND)))));
  }

  /** Confirm repeat { note? }: the earlier approved design copied, approved and locked (artWork_lock) */
  @Post(':id/confirm-repeat')
  @RequirePermission(LOCK)
  @HttpCode(200)
  async confirmRepeat(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const doc = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, AW, LOCK, NOT_FOUND);
      await this.artworks.confirmRepeat(ctx, uuid, { note: blank(body?.note) ? undefined : body.note });
      return this.doc(ctx, uuid);
    });
    return oldOk('ArtWork confirmed as a repeat', mongoIds(doc));
  }

  /** Its change requests (Rev3 §01 step 05, §10), latest first; the open one with what it affects now */
  @Get(':id/changes')
  @RequirePermission(`${RIGHT}_read`)
  async changes(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Change requests', mongoIds(await readAs(this.db, who, async (ctx) => this.artworks.changesOf(ctx, await ownedDoc(this.docs, ctx, who, id, AW, `${RIGHT}_read`, NOT_FOUND)))));
  }

  /** Change request { cause: client / ours / spec, reason, newFile? } on a locked ArtWork: its order held */
  @Post(':id/change')
  @RequirePermission(CHANGE)
  @HttpCode(200)
  async raiseChange(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Change request raised', mongoIds(await runAs(this.db, who, async (ctx) => this.artworks.raiseChange(ctx, await ownedDoc(this.docs, ctx, who, id, AW, CHANGE, NOT_FOUND),
      { cause: body?.cause, reason: body?.reason, newFile: blank(body?.newFile) ? undefined : body.newFile }))));
  }

  /** { decision: approved / rejected, note } on the raised change request */
  @Post(':id/change/decide')
  @RequirePermission(CHANGE_APPROVE)
  @HttpCode(200)
  async decideChange(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Change request decided', mongoIds(await runAs(this.db, who, async (ctx) => this.artworks.decideChange(ctx, await ownedDoc(this.docs, ctx, who, id, AW, CHANGE_APPROVE, NOT_FOUND),
      { decision: body?.decision, note: blank(body?.note) ? undefined : body.note }))));
  }

  /** { disposition }: the approved change verified on the new locked version; the hold comes off */
  @Post(':id/change/verify')
  @RequirePermission(CHANGE_APPROVE)
  @HttpCode(200)
  async verifyChange(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Change request verified', mongoIds(await runAs(this.db, who, async (ctx) => this.artworks.verifyChange(ctx, await ownedDoc(this.docs, ctx, who, id, AW, CHANGE_APPROVE, NOT_FOUND), { disposition: body?.disposition }))));
  }

  /** { checks: { dieline: true, … } }: done or taken back */
  @Post(':id/prepress')
  @RequirePermission(`${RIGHT}_update`)
  @HttpCode(200)
  async setPrepress(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Prepress checks saved', mongoIds(await runAs(this.db, who, async (ctx) => this.artworks.setChecks(ctx, await ownedDoc(this.docs, ctx, who, id, AW, `${RIGHT}_update`, NOT_FOUND), { checks: (body?.checks ?? {}) as Record<string, unknown> }))));
  }

  /** Send Link { googleDriveLinks | googleDriveLink, artworkPages, email, viewerEmails, designerName, isAttachmentRequired } */
  @Post(':id/send-link')
  @RequirePermission(`${RIGHT}_update`)
  @HttpCode(200)
  async sendLink(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const b = body || {};
    const links = Array.isArray(b.googleDriveLinks) ? b.googleDriveLinks : blank(b.googleDriveLink) ? [] : [b.googleDriveLink];
    const pages = Array.isArray(b.artworkPages) ? b.artworkPages : [];
    if (!links.length && !pages.length) throw new CompatError(400, 'Google Drive link or artwork pages are required');
    const out = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, AW, `${RIGHT}_update`, NOT_FOUND);
      // The Artwork Number typed with it is saved on the order first (the current app's Send Link took it too)
      await this.saveArtworkNumber(ctx, await this.artworkNumberOf(ctx, uuid, b.artWorkNumber));
      const sent = await this.artworks.sendLink(ctx, uuid, {
        driveLinks: links, pages, attachmentRequired: b.isAttachmentRequired === true || b.isAttachmentRequired === 'true',
        ...(b.email !== undefined ? { artworkEmail: blank(b.email) ? null : String(b.email) } : {}),
        ...(Array.isArray(b.viewerEmails) ? { viewerEmails: b.viewerEmails.map(String).filter((e) => e.trim()) } : {}),
        ...(isId(refOf(b.designerName)) ? { designerId: await platformId(ctx.tx, users, refOf(b.designerName), 'Designer not found') } : {}),
      });
      return { success: true, message: mailWords('Link', sent.links, this.outbound.emailOff()), approvalLink: sent.links[0]?.linkPath ?? null, links: sent.links, artWork: await this.doc(ctx, uuid) };
    });
    return oldOk(out.message, mongoIds(out));
  }

  @Post(':id/send-reminder')
  @RequirePermission(`${RIGHT}_update`)
  @HttpCode(200)
  async sendReminder(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const out = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, AW, `${RIGHT}_update`, NOT_FOUND);
      const b = body || {};
      const n = b.reminderNumber ?? b.reminderNo;
      // As the current app's: the form's artwork email, viewers (added) and designer go with it
      const sent = await this.artworks.sendReminder(ctx, uuid, {
        ...(n === undefined ? {} : { reminderNo: Number(n) }),
        ...(b.email !== undefined ? { artworkEmail: blank(b.email) ? null : String(b.email) } : {}),
        ...(Array.isArray(b.viewerEmails) ? { viewerEmails: b.viewerEmails.map(String).filter((e) => e.trim()) } : {}),
        ...(isId(refOf(b.designerName)) ? { designerId: await platformId(ctx.tx, users, refOf(b.designerName), 'Designer not found') } : {}),
      });
      return { reminderNo: sent.reminderNo, links: sent.links, artWork: await this.doc(ctx, uuid) };
    });
    return oldOk(mailWords(`Reminder ${out.reminderNo}`, out.links, this.outbound.emailOff()), mongoIds(out.artWork));
  }

  /** Reading a Google Drive folder's files needs Google's API, which the platform does not call */
  @Post(':id/sync-links')
  @RequirePermission(`${RIGHT}_update`)
  @HttpCode(200)
  async syncLinks(@Auth() who: Principal, @Param('id') id: string) {
    await readAs(this.db, who, (ctx) => ownedDoc(this.docs, ctx, who, id, AW, `${RIGHT}_update`, NOT_FOUND));
    throw new CompatError(400, 'Reading a Google Drive folder is not available: send the files\' own links');
  }

  /**
   * Cancel Approval: waiting for the client, the link is withdrawn (artWork_update); approved, the approval is
   * reverted (artWork_revert, as the platform's revert)
   */
  @Post(':id/cancel-approval')
  @RequirePermission(`${RIGHT}_update`)
  @HttpCode(200)
  async cancelApproval(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    const doc = await runAs(this.db, who, async (ctx) => {
      const uuid = await ownedDoc(this.docs, ctx, who, id, AW, `${RIGHT}_update`, NOT_FOUND);
      const reason = reasonOf(body || {}) ?? textOf(body?.cancellationReason) ?? '';
      // Master › Reasons › approval_cancel's Order Cancel (code ORDER_CANCEL): the order is cancelled, so the ArtWork
      // goes to Cancelled Records as the current app did, with the list's Cancel right; refused while a Job Sheet is open
      if (textOf(body?.reasonCode).trim().toUpperCase() === 'ORDER_CANCEL') {
        await ownedDoc(this.docs, ctx, who, uuid, AW, `${RIGHT}_delete`, NOT_FOUND);
        await this.artworks.cancelForOrder(ctx, uuid, reason || 'Order Cancel');
        return this.doc(ctx, uuid);
      }
      const status = (await this.artworks.get(ctx, uuid)).status;
      if (status === 'approved') {
        await ownedDoc(this.docs, ctx, who, uuid, AW, REVERT, NOT_FOUND);
        await this.artworks.revert(ctx, uuid, reason);
      } else await this.artworks.withdraw(ctx, uuid, reason);
      return this.doc(ctx, uuid);
    });
    return oldOk('Artwork approval cancelled successfully', mongoIds(doc));
  }
}

/** The browser's device for approval links (one cookie for every link, as the platform's page) */
const DEVICE_COOKIE = 'aw_device';
const PUBLIC_PATH = '/compat/api/public/art-work';
const deviceOf = (req: Request): string | null => {
  const header = req.headers['x-device-id'];
  if (typeof header === 'string' && header) return header.trim();
  const cookie = (req.headers.cookie || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${DEVICE_COOKIE}=`));
  if (!cookie) return null;
  try { return decodeURIComponent(cookie.slice(DEVICE_COOKIE.length + 1)); } catch { return null; }
};
const NOT_VALID = 'This approval link is not valid';

/**
 * The client's approval page (no sign-in: the link is the key), as the current app's /api/public/art-work/approval/:id
 * (?company=&token=, the link the platform sends: modules/artwork/domain/tokens.ts) on the platform's
 * ArtworkApprovalService: the page (the first open binds the device), the decision. The screens' public base is
 * VITE_SERVER_URL without /admin: /compat/api/public here. Uploads and Google Drive file bytes are not served.
 */
@Controller('compat/api/public')
@UseFilters(CompatExceptionFilter)
@UseInterceptors(CompatStatusInterceptor)
export class CompatPublicArtworkController {
  private readonly masters: SalesMasters;

  constructor(
    private readonly approvals: ArtworkApprovalService,
    private readonly db: DbService,
    private readonly sobs: SobService,
    clients: ClientsService, products: ProductsService, categories: CategoriesService, paperTypes: PaperTypesService,
    orderModes: OrderModesService, options: ProcessOptionsService, items: ItemsService, usersService: UsersService,
  ) {
    this.masters = { clients, products, categories, paperTypes, orderModes, options, items, users: usersService };
  }

  /** The job's details for the page, read in the link's company (the page has no sign-in) */
  private async withJob(page: Record<string, unknown>, data: unknown) {
    const d = data as { tenantId?: string; sobId?: string; designerId?: string | null };
    if (!d.tenantId) return page;
    const job = await this.db.inContext({ tenantId: d.tenantId }, (ctx) => jobDetailsOf(ctx, this.sobs, this.masters, d.sobId, d.designerId));
    return { ...page, ...job };
  }

  private linkOf(id: string, query: Body): { company: string; token: string } {
    const company = textOf(query.company).trim();
    const token = textOf(query.token).trim();
    if (!company || !token || !LEGACY_ID.test(id)) throw new CompatError(404, NOT_VALID);
    return { company, token };
  }

  private checked(id: string, page: PublicPage & { artworkId?: string }) {
    if (!page.artworkId || legacyId(page.artworkId) !== id.toLowerCase()) throw new CompatError(404, NOT_VALID);
    return page.artworkId;
  }

  @Public()
  @Get('art-work/approval/:id')
  async view(@Param('id') id: string, @Query() query: Body, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const { company, token } = this.linkOf(id, query);
    const { data, deviceId } = await this.approvals.view(company, token, deviceOf(req), req.headers['user-agent'] ?? null);
    const artworkId = this.checked(id, data as PublicPage & { artworkId?: string });
    if (deviceId) {
      const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
      res.cookie(DEVICE_COOKIE, deviceId, { httpOnly: true, secure, sameSite: secure ? 'none' : 'lax', path: PUBLIC_PATH, maxAge: 365 * 864e5 });
      res.setHeader('X-Device-Id', deviceId);
    }
    return oldOk('ArtWork fetched successfully', mongoIds(await this.withJob({ ...oldPublicPage(artworkId, data as PublicPage, token), deviceId }, data)));
  }

  @Public()
  @Post('art-work/approval/:id/submit')
  @HttpCode(200)
  async submit(@Param('id') id: string, @Query() query: Body, @Req() req: Request, @Body() body: Body) {
    const { company, token } = this.linkOf(id, query);
    const b = body || {};
    const decided = await this.approvals.decide(company, token, deviceOf(req), {
      decision: textOf(b.decision), notes: blank(b.notes) ? null : String(b.notes), clientName: blank(b.clientName) ? null : String(b.clientName),
      annotations: Array.isArray(b.annotations) ? b.annotations : [], clientAttachments: Array.isArray(b.clientAttachments) ? b.clientAttachments.map(String) : [],
      // The pages with the marks stamped on them (annotatedImages): kept as the ArtWork's files when there are marks
      markedPages: b.annotatedImages === undefined || b.annotatedImages === null ? undefined : (Array.isArray(b.annotatedImages) ? b.annotatedImages : [b.annotatedImages]),
    }, req.headers['user-agent'] ?? null);
    void decided;
    const { data } = await this.approvals.view(company, token, deviceOf(req), req.headers['user-agent'] ?? null);
    const artworkId = this.checked(id, data as PublicPage & { artworkId?: string });
    return oldOk('Feedback submitted successfully', mongoIds(await this.withJob(oldPublicPage(artworkId, data as PublicPage, token), data)));
  }

  /** The current app proxies a Google Drive file's bytes here: the platform does not fetch from Google */
  @Public()
  @Get('art-work/raw/:fileId')
  async raw() {
    throw new CompatError(404, 'The file is not served here: open its Google Drive link');
  }

  /** The current app's public upload of the client's attachment: the platform takes the attachment's link with the decision */
  @Public()
  @Post('upload-feedback')
  @HttpCode(200)
  async upload() {
    throw new CompatError(400, 'Uploading a file here is not available: paste a link to the signed copy instead');
  }
}
