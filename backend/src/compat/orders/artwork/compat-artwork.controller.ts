import { DEFAULT_TIME_ZONE } from '../../../common/local-dates';
import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query, Req, Res, UseFilters, UseInterceptors } from '@nestjs/common';
import type { Request, Response } from 'express';
import { can, Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { Ctx, DbService } from '../../../db/db.service';
import { eq, inArray } from 'drizzle-orm';
import { artworks, categories, clients, ordersReceived, paperTypes, products, salesOrderBookings, users } from '../../../db/schema';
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

const RIGHT = 'artWork';
const REVERT = 'artWork_revert';
/** The Job Sheet form's artwork picker: any one of these, as the current app's route */
export const PICKER_READERS = ['artWork_read', 'jobSheetPreparation_read', 'jobSheetPreparation_create', 'jobSheetPreparation_update'];
const NOT_FOUND = 'ArtWork not found';
type Body = Record<string, unknown>;
const blank = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && !v.trim());
const refOf = (v: unknown): unknown => (v && typeof v === 'object' && !Array.isArray(v) ? ((v as Body)._id ?? (v as Body).id) : v);
const isId = (v: unknown) => typeof v === 'string' && (LEGACY_ID.test(v) || UUID.test(v));
const emptyPage = (p: { page: number; limit: number }) => ({ data: [], pagination: { total: 0, page: p.page, limit: p.limit, totalPages: 0, hasNextPage: false, hasPrevPage: p.page > 1 } });
/** A whole page of ArtWorks this long or shorter is answered with whole documents; longer ones (the dashboard's counts) with list rows */
const DETAILED = 100;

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
    clients: ClientsService, products: ProductsService, categories: CategoriesService, paperTypes: PaperTypesService,
    orderModes: OrderModesService, options: ProcessOptionsService, items: ItemsService, usersService: UsersService,
  ) {
    this.masters = { clients, products, categories, paperTypes, orderModes, options, items, users: usersService };
  }

  private async doc(ctx: Ctx, id: string) {
    const a = await this.artworks.get(ctx, id) as PlatformArtwork;
    const sob = await this.sobs.get(ctx, a.sobId) as PlatformSob;
    const ids = sobMasterIds(sob);
    if (a.createdBy) ids.users.push(a.createdBy);
    const m = await loadMasters(ctx, this.masters, [ids]);
    // The UPS its product usually prints (owner 2026-11-17): the Job Sheet row starts with it
    const [usual] = a.order.productId ? await ctx.tx.select({ ups: products.ups }).from(products).where(eq(products.id, a.order.productId)).limit(1) : [];
    return { ...oldArtwork(a, oldSob(sob, m)), ups: usual?.ups ?? null, createdBy: userRef(m, a.createdBy) };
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
        const out = [];
        for (const v of ids) {
          const id = await platformId(ctx.tx, artworks, v).catch(() => null);
          if (id) { try { out.push(await this.doc(ctx, await ownedDoc(this.docs, ctx, who, id, AW, `${RIGHT}_read`, NOT_FOUND))); } catch { /* not readable */ } }
        }
        return { data: out, pagination: { total: out.length, page: 1, limit: Math.max(out.length, 1), totalPages: out.length ? 1 : 0, hasNextPage: false, hasPrevPage: false } };
      }
      const ask: Body = {};
      if (q.search) ask.q = q.search;
      for (const [field, key, table] of [['client', 'clientId', clients], ['product', 'productId', products], ['salesOrderBookingId', 'sobId', salesOrderBookings]] as const) {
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
      const data = got.data.length <= DETAILED
        ? await Promise.all(got.data.map((r) => this.doc(ctx, r.id)))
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
    const status = typeof query.status === 'string' && query.status ? query.status : undefined;
    const got = await readAs(this.db, who, async (ctx) => this.artworks.list(ctx, { ...await listAsked(ctx, query), status }, scopeOfAny(who, [`${RIGHT}_read`]), paging));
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
      const got = await this.artworks.list(ctx, { status: 'pending,approval_pending,approved,correction_required,rejected', ...(search ? { q: search } : {}) }, scope, { page: 1, limit: 5000, offset: 0 });
      const orderIds = [...new Set(got.data.map((r) => r.orderId))];
      const heads = orderIds.length
        ? await ctx.tx.select({ id: ordersReceived.id, categoryId: ordersReceived.categoryId, paperTypeId: ordersReceived.paperTypeId }).from(ordersReceived).where(inArray(ordersReceived.id, orderIds))
        : [];
      const lines = await this.pending.stillToPlanByLine(ctx, orderIds);
      const rows = got.data
        .filter((r) => {
          const h = heads.find((x) => x.id === r.orderId);
          if (cats.length && !(h && cats.includes(h.categoryId))) return false;
          // An order with no paper type is never hidden: it would have no way onto a Job Sheet
          return !pts.length || !h?.paperTypeId || pts.includes(h.paperTypeId);
        })
        .map((r) => {
          const ls = lines.filter((l) => l.orderId === r.orderId);
          return { id: r.id, ls, left: ls.reduce((t, l) => t + l.left, 0), chosen: selected.includes(r.id) };
        })
        .filter((x) => x.left > 0 || x.chosen)
        .sort((a, b) => Number(b.chosen) - Number(a.chosen));
      const data = [];
      for (const x of rows.slice((page - 1) * limit, page * limit)) {
        const doc = await this.doc(ctx, x.id);
        const batches = (doc.batches as Body[]).map((b) => ({ ...b, batchId: b._id, calculatedPendingQty: x.ls.find((l) => l.batchId === b._id)?.left ?? 0 }));
        data.push({ ...doc, batches, pendingQty: x.left, calculatedPendingQty: x.left });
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
      const got = await this.artworks.list(ctx, { q: number, status: 'pending,approval_pending,approved,correction_required,rejected' }, scopeOfAny(who, [`${RIGHT}_read`]), { page: 1, limit: 50, offset: 0 });
      const except = isId(textOf(query.excludeId)) ? textOf(query.excludeId).toLowerCase() : '';
      return got.data.some((r) => (r.artworkNumber ?? '').trim().toUpperCase() === number.toUpperCase() && legacyId(r.id) !== except && r.id !== except);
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
      if (Object.keys(input).some((k) => k !== 'reason')) {
        // Owner 2026-11-21: what a role's name used to allow is a right the server checks too
        const current = await this.artworks.get(ctx, uuid);
        if (current.status === 'approved' && !can(who, 'completedOrder_edit')) {
          throw new CompatError(403, `${current.number} is approved: it is changed by who may change completed ArtWorks (completedOrder_edit)`);
        }
        if (input.designerId && input.designerId !== who.userId && input.designerId !== current.designerId && !can(who, 'designer_chooseAny')) {
          throw new CompatError(403, 'You may name only yourself as the designer (designer_chooseAny)');
        }
        await this.artworks.update(ctx, uuid, input);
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
        });
      }
      return this.doc(ctx, uuid);
    });
    return oldOk(cancel ? 'ArtWork deleted successfully' : 'ArtWork updated successfully', mongoIds(doc));
  }

  /** The prepress checks of the design being prepared, and the revision in use */
  @Get(':id/prepress')
  @RequirePermission(`${RIGHT}_read`)
  async prepress(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Prepress checks', mongoIds(await readAs(this.db, who, async (ctx) => this.artworks.prepress(ctx, await ownedDoc(this.docs, ctx, who, id, AW, `${RIGHT}_read`, NOT_FOUND)))));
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
      const n = body?.reminderNumber ?? body?.reminderNo;
      const sent = await this.artworks.sendReminder(ctx, uuid, n === undefined ? {} : { reminderNo: Number(n) });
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
  constructor(private readonly approvals: ArtworkApprovalService) {}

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
    const { data, deviceId } = await this.approvals.view(company, token, deviceOf(req));
    const artworkId = this.checked(id, data as PublicPage & { artworkId?: string });
    if (deviceId) {
      const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
      res.cookie(DEVICE_COOKIE, deviceId, { httpOnly: true, secure, sameSite: secure ? 'none' : 'lax', path: PUBLIC_PATH, maxAge: 365 * 864e5 });
      res.setHeader('X-Device-Id', deviceId);
    }
    return oldOk('ArtWork fetched successfully', mongoIds({ ...oldPublicPage(artworkId, data as PublicPage, token), deviceId }));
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
    });
    void decided;
    const { data } = await this.approvals.view(company, token, deviceOf(req));
    const artworkId = this.checked(id, data as PublicPage & { artworkId?: string });
    return oldOk('Feedback submitted successfully', mongoIds(oldPublicPage(artworkId, data as PublicPage, token)));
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
    throw new CompatError(400, 'Uploading a file here is not available: paste the file\'s link in your notes');
  }
}
