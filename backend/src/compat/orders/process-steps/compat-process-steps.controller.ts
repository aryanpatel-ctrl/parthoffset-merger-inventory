import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Type, UseFilters, UseInterceptors } from '@nestjs/common';
import { eq, inArray, sql } from 'drizzle-orm';
import { assertCan, can, Principal } from '../../../core/authz/authz';
import { DocumentService } from '../../../core/documents/documents.service';
import { Ctx, DbService } from '../../../db/db.service';
import { changeLog, items, jobSheets, machines, processSteps, suppliers, users } from '../../../db/schema';
import { Auth, Public, RequirePermission } from '../../../modules/auth/auth.guard';
import { stageOf, STEP_KINDS, StepKind, stepRight } from '../../../modules/process-steps/domain/process-step-rules';
import { ProcessStepsService } from '../../../modules/process-steps/process-steps.service';
import { JS } from '../../../modules/production/production-types';
import { scopeOfAny } from '../../../core/authz/data-scope';
import { platformId } from '../../compat-ids';
import { CompatController, CompatError, CompatExceptionFilter, CompatStatusInterceptor, oldOk } from '../../compat-http';
import { conditionsOn, mongoIds, oldListQuery } from '../../compat-shapes';
import { docOfType, oldPaging, readAs, runAs } from '../orders-shared';
import { changedDetails, dayIn, detailsIn, idIn, memberStatusesFor, OLD_KINDS, oldStep, reasonIn, StepView, statusesFor } from './step-shapes';

type Doc = Record<string, unknown>;
/** A list page this long or shorter is answered with whole steps; longer ones (the dashboard's counts) with list rows */
const DETAILED = 100;
const emptyPage = (p: { page: number; limit: number }) => ({ data: [], pagination: { total: 0, page: p.page, limit: p.limit, totalPages: 0, hasNextPage: false, hasPrevPage: p.page > 1 } });

type PlatformStep = Awaited<ReturnType<ProcessStepsService['get']>>;

/** A step's page as the shapes read it (step-shapes.ts StepView): the platform's step, its users' names */
const viewOf = async (ctx: Ctx, s: PlatformStep): Promise<StepView> => {
  const details = (s.details ?? {}) as unknown as StepView['details'];
  // Who made it, its designer, who sent each round and who decided it (the history's User column), and the users its details name
  const userIds = [s.designerId, s.createdBy, ...s.rounds.flatMap((r) => [r.sentBy, r.review?.decidedBy ?? null]), ...JSON.stringify(details).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) ?? []].filter((x): x is string => !!x);
  const names = userIds.length ? await ctx.tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, [...new Set(userIds)])) : [];
  const userNames = Object.fromEntries(names.map((u) => [u.id, u.name]));
  const marks = await marksOf(ctx, s.id);
  return {
    id: s.id, number: s.number, kind: s.kind as StepKind, status: s.status, currentRound: s.currentRound, cancelReason: s.cancelReason, createdAt: s.createdAt, updatedAt: s.updatedAt,
    createdBy: s.createdBy, sheet: { id: s.sheet.id, number: s.sheet.number, jobSize: s.sheet.jobSize, status: s.sheet.status },
    rows: s.rows.map((r) => ({
      artworkId: r.artworkId, artworkNumber: r.artworkNumber, sobNumber: r.sobNumber, productName: r.productName, clientName: r.clientName, ups: r.ups,
      // The SOB's process, as the old Job Sheet's artWorkDetails carried it: the plate form's colours and plates come from it
      front: sideIn(r.front), back: sideIn(r.back), dieCut: !!r.dieCut, emboss: !!r.emboss,
    })),
    artwork: s.artwork ? { id: s.artwork.id, number: s.artwork.number } : null,
    supplier: s.supplier ? { id: s.supplier.id, name: s.supplier.name, email: s.supplier.email ?? null } : null,
    machineName: s.machine?.name ?? null, machineId: s.machine?.id ?? null,
    designer: s.designerId ? { id: s.designerId, name: userNames[s.designerId] ?? '' } : null,
    details, fileUrl: s.fileUrl, fileName: s.fileName ?? null, requirements: s.requirements,
    rounds: s.rounds.map((r) => ({
      roundNo: r.roundNo, sentAt: r.sentAt, sentBy: r.sentBy, supplierName: r.supplierName, fileUrl: r.fileUrl, requirements: r.requirements,
      links: r.links.map((l) => ({ kind: l.kind, email: l.email, openedAt: l.openedAt })), responses: r.responses, review: r.review,
    })),
    tool: s.tool ? { id: s.tool.id, code: s.tool.code } : null,
    userNames: { ...userNames, ...(await namesOf(ctx, [...(s.history ?? []), ...marks].map((h) => h.userId))) }, inks: await inksOf(ctx, details, s.rows),
    groupId: s.groupId, entry: s.entry, coatingName: s.coatingName, history: [...(s.history ?? []), ...marks],
    stage: s.stage, qc: s.qc, vendorStock: s.vendorStock,
  };
};

const namesOf = async (ctx: Ctx, ids: (string | null)[]) => {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  if (!wanted.length) return {};
  return Object.fromEntries((await ctx.tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, wanted))).map((u) => [u.id, u.name]));
};

/** The Pantone inks an extra plate line names, by id (the form shows their names) */
/** The step's own marks the History & Tracking shows (sends, views and answers come from its rounds): received, taken back, cancelled, reinstated */
const MARK_WORDS: Record<string, string> = {
  mark_done: 'Marked Received', undo_done: 'Received Taken Back', undo_done_viewed: 'Received Taken Back', undo_done_responded: 'Received Taken Back', undo_done_approved: 'Received Taken Back',
  undo_done_unsent: 'Received Taken Back', cancel: 'Cancelled', reinstate: 'Reinstated', reuse: 'Tool Reused', make_new: 'Tool Reuse Taken Back',
};
const marksOf = async (ctx: Ctx, id: string) => {
  const rows = await ctx.tx.select({ at: changeLog.at, userId: changeLog.userId, reason: changeLog.reason, action: sql<string>`${changeLog.meta}->>'action'` })
    .from(changeLog).where(sql`${changeLog.docId} = ${id} and ${changeLog.action} in ('transition', 'cancel') and ${changeLog.meta}->>'action' in (${sql.join(Object.keys(MARK_WORDS).map((k) => sql`${k}`), sql`, `)})`)
    .orderBy(changeLog.seq);
  return rows.map((r) => ({ type: 'log' as const, at: r.at, userId: r.userId, action: MARK_WORDS[r.action] ?? r.action, by: null, role: null, fileUrl: null, comments: r.reason }));
};

/** A row's side as the shapes read it (colours, Pantone inks, foils) */
const sideIn = (s: { colors: Record<string, boolean>; pantoneInkIds?: string[]; foils?: boolean; foilsDetails?: string[] } | null | undefined) =>
  (s ? { colors: { ...s.colors }, pantoneInkIds: s.pantoneInkIds ?? [], foils: !!s.foils, foilsDetails: s.foilsDetails ?? [] } : null);

/** The Pantone inks the step names by id (its extra plates', and its artworks' sides): their names */
const inksOf = async (ctx: Ctx, details: StepView['details'], rows: { front?: { pantoneInkIds?: string[] } | null; back?: { pantoneInkIds?: string[] } | null }[] = []) => {
  const ids = [...new Set([
    ...(details.kind === 'printing_plate' ? details.extras.flatMap((e) => e.inkIds ?? []) : []),
    ...rows.flatMap((r) => [...(r.front?.pantoneInkIds ?? []), ...(r.back?.pantoneInkIds ?? [])]),
  ])];
  if (!ids.length) return {};
  return Object.fromEntries((await ctx.tx.select({ id: items.id, name: items.name }).from(items).where(inArray(items.id, ids))).map((i) => [i.id, i]));
};

/**
 * A list row as a StepView without its rounds (pages longer than DETAILED): its artworks with their SOB and product from
 * the list's report fields (a long list still shows them)
 */
const rowView = (r: Doc): StepView => ({
  // Where it stands on the one flow (owner 2026-12-26): a received step waiting for its QC shows so on the lists
  stage: stageOf(r.status as string, (r.qcState as string | null) ?? null),
  id: r.id as string, number: r.number as string, kind: r.kind as StepKind, status: r.status as string, currentRound: Number(r.currentRound) || 0, cancelReason: (r.cancelReason as string) ?? null,
  createdAt: r.createdAt as Date, updatedAt: r.updatedAt as Date, sheet: { id: r.sheetId as string, number: r.sheetNumber as string, jobSize: (r.jobSize as string) ?? null },
  rows: ((r.artworkNumbers as string[] | undefined) ?? []).map((a, i) => ({
    artworkId: i === 0 && r.artworkId ? (r.artworkId as string) : '', artworkNumber: a, sobNumber: ((r.sobNumbers as string[] | undefined) ?? [])[i] ?? '',
    productName: ((r.productNames as string[] | undefined) ?? [])[i] ?? ((r.productNames as string[] | undefined) ?? [])[0] ?? null, referenceId: ((r.referenceIds as string[] | undefined) ?? [])[i] ?? null,
  })),
  groupId: (r.groupId as string) ?? null, coatingName: (r.coatingName as string) ?? null,
  artwork: r.artworkId ? { id: r.artworkId as string, number: (r.artworkNumber as string) ?? '' } : null,
  supplier: r.supplierId ? { id: r.supplierId as string, name: (r.supplierName as string) ?? '' } : null, machineName: (r.machineName as string) ?? null, machineId: (r.machineId as string) ?? null,
  designer: r.designerId ? { id: r.designerId as string, name: '' } : null, details: (r.details ?? {}) as StepView['details'], fileUrl: (r.fileUrl as string) ?? null,
  requirements: null, rounds: null, tool: r.toolId ? { id: r.toolId as string, code: (r.toolCode as string) ?? '' } : null, userNames: {}, inks: {},
});

/**
 * One kind's Process Approval screen, as the current app's /admin/<printing-plate | coating-plate | die-drawing | foils
 * | emboss> (main:backend/modules/process_approval): the list (its tabs' filter read by step-shapes.ts), make the kind's
 * step(s) for a Job Sheet, the step, its edit (PUT: the details, vendor, machine, designer, a foils / emboss draft;
 * status 3 cancels, the Cancelled Records' revoke reinstates), Send Plate, the Pending tab's cancel and (die drawing)
 * the designer's decision. On the platform's ProcessStepsService, each kind under its own rights for the sheet's plant.
 */
const stepController = (kind: StepKind): Type => {
  const k = OLD_KINDS[kind];
  const right = STEP_KINDS[kind].right;
  const NOT_FOUND = `${k.words} not found`;

  @CompatController(k.path)
  class CompatStepController {
    constructor(private readonly db: DbService, private readonly docs: DocumentService, private readonly steps: ProcessStepsService) {}

    /** The step of this kind, the caller holding the kind's right for its sheet's plant */
    private async owned(ctx: Ctx, who: Principal, id: string, action: 'read' | 'update' | 'delete') {
      const uuid = await platformId(ctx.tx, processSteps, id, NOT_FOUND);
      const { kind: was, doc } = await this.steps.head(ctx, uuid);
      if (was !== kind) throw new CompatError(404, NOT_FOUND);
      assertCan(who, stepRight(kind, action), { companyId: doc.companyId, plantId: doc.plantId }, `work on ${doc.label}`);
      return uuid;
    }

    private async doc(ctx: Ctx, uuid: string) {
      return oldStep(await viewOf(ctx, await this.steps.get(ctx, uuid)));
    }

    /** The form's body as the platform's edit (only what changed): vendor, machine, designer, the kind's details, a draft */
    private async editOf(ctx: Ctx, uuid: string, body: Doc) {
      const before = await this.steps.get(ctx, uuid);
      const input: Record<string, unknown> = {};
      if (body.vendorName !== undefined) {
        const ref = idIn(body.vendorName);
        input.supplierId = ref ? await platformId(ctx.tx, suppliers, ref, 'Vendor not found') : null;
      }
      if (k.machineField && body[k.machineField] !== undefined) {
        const ref = idIn(body[k.machineField]);
        // Its machine by id (an older screen's machine name is found by that exact name); one not found is refused, never
        // silently cleared (owner 2026-11-21: a plate's save wiped its machine)
        if (!ref) input.machineId = null;
        else if (/^[0-9a-f]{24}$|^[0-9a-f-]{36}$/i.test(String(ref).trim())) input.machineId = await platformId(ctx.tx, machines, ref, 'Machine not found');
        else {
          const [m] = await ctx.tx.select({ id: machines.id }).from(machines).where(sql`lower(${machines.name}) = lower(${String(ref).trim()})`).limit(1);
          if (!m) throw new CompatError(404, `Machine ${String(ref).trim()} not found: choose one from the list`);
          input.machineId = m.id;
        }
      }
      if (body.designerName !== undefined) {
        const ref = idIn(body.designerName);
        input.designerId = ref && /^[0-9a-f]{24}$|^[0-9a-f-]{36}$/i.test(ref) ? await platformId(ctx.tx, users, ref, 'Designer not found') : before.designerId;
      }
      const inks = await this.inkIds(ctx, body);
      const designers = await this.entryDesigners(ctx, body);
      const details = changedDetails(before.details as never, detailsIn(kind, body, (ref) => designers.get(String(idIn(ref) ?? '').toLowerCase()) ?? null, (ref) => inks.get(String(ref ?? '').toLowerCase()) ?? null));
      if (details) input.details = details;
      // The form's status: Draft saves a draft; Complete finishes it (the old team's complete); an entry's other steps'
      // draft_child / complete_child follow their entry (nothing to do here)
      const asked = String(body[k.statusField] ?? '').toLowerCase().trim();
      if ((kind === 'foils' || kind === 'emboss') && asked === 'draft' && before.status !== 'draft' && ['pending'].includes(before.status)) input.draft = true;
      if ((kind === 'foils' || kind === 'emboss') && ['complete', 'completed'].includes(asked) && !['done', 'approved', 'reused', 'cancelled'].includes(before.status)) input.complete = true;
      for (const f of ['supplierId', 'machineId', 'designerId'] as const) if (input[f] !== undefined && input[f] === (before as Record<string, unknown>)[f]) delete input[f];
      // A plate received: the form shows the rest read only, and saves its extra plates only (what the form works out
      // again on its own, such as the plate counts, is not an edit)
      if ((kind === 'printing_plate' || kind === 'coating_plate') && before.status === 'done') {
        for (const f of ['supplierId', 'machineId', 'designerId', 'draft', 'complete'] as const) delete input[f];
        const extras = input.details && (input.details as Record<string, unknown>).extras;
        if (extras === undefined) delete input.details; else input.details = { extras };
      }
      const reason = reasonIn(body);
      if (reason) input.reason = reason;
      return input;
    }

    /** The Pantone inks an extra plate entry names (ids or { _id }), each as the platform's id */
    /**
     * Each extra plate entry's designer as the platform's user id: by the id the form's designer list gives (the short
     * one) or the full one the page was sent, else by the name shown; one not found refuses the save
     */
    private async entryDesigners(ctx: Ctx, body: Doc) {
      const out = new Map<string, string>();
      const rows = [...(Array.isArray(body.extraPlateEntries) ? body.extraPlateEntries : []), ...(Array.isArray(body.extras) ? (body.extras as Doc[]).map((x) => ({ entryDesignerId: x?.designerId })) : [])] as Doc[];
      for (const e of rows) {
        const ref = idIn(e?.entryDesignerId);
        if (ref && !out.has(ref.toLowerCase())) {
          const id = /^[0-9a-f]{24}$|^[0-9a-f-]{36}$/i.test(ref) ? await platformId(ctx.tx, users, ref).catch(() => null) : null;
          if (id) out.set(ref.toLowerCase(), id);
        }
        const name = typeof e?.entryDesignerName === 'string' ? e.entryDesignerName.trim() : '';
        if (name && !out.has(name.toLowerCase())) {
          const [u] = await ctx.tx.select({ id: users.id }).from(users).where(sql`lower(${users.name}) = lower(${name})`).limit(1);
          if (u) out.set(name.toLowerCase(), u.id);
        }
      }
      return out;
    }

    private async inkIds(ctx: Ctx, body: Doc) {
      const refs = (Array.isArray(body.extraPlateEntries) ? body.extraPlateEntries : []).flatMap((e: Doc) => ['extraFrontSide', 'extraBackSide']
        .flatMap((sd) => (((e?.[sd] as Doc | undefined)?.pantoneInkCodes ?? []) as unknown[]).map((x) => idIn(x)).filter((x): x is string => !!x)))
        .concat((Array.isArray(body.extras) ? body.extras : []).flatMap((e: Doc) => (Array.isArray(e?.inkIds) ? e.inkIds : []).map((x: unknown) => idIn(x)).filter((x): x is string => !!x)));
      const out = new Map<string, string>();
      for (const ref of [...new Set(refs)]) {
        const id = await platformId(ctx.tx, items, ref).catch(() => null);
        if (!id) throw new CompatError(404, 'A Pantone ink chosen for an extra plate is not an item');
        out.set(ref.toLowerCase(), id);
      }
      return out;
    }

    /**
     * The entry's steps the form sends (selectedEmbossIds / selectedFoilIds: this step first, then the others), as the
     * platform's ids; undefined when the form sends none
     */
    private async entryIds(ctx: Ctx, uuid: string, body: Doc): Promise<string[] | undefined> {
      if (kind !== 'foils' && kind !== 'emboss') return undefined;
      const list = body[kind === 'foils' ? 'selectedFoilIds' : 'selectedEmbossIds'];
      if (!Array.isArray(list)) return undefined;
      const out: string[] = [];
      for (const ref of list.map((x) => idIn(x)).filter((x): x is string => !!x)) {
        const id = await platformId(ctx.tx, processSteps, ref).catch(() => null);
        if (!id) throw new CompatError(404, `A ${k.words.toLowerCase()} record chosen for the entry is not found`);
        if (id !== uuid && !out.includes(id)) out.push(id);
      }
      return out;
    }

    /** The edit, with the entry it makes (several sheets' foils / emboss steps in one) put together first */
    private async save(ctx: Ctx, uuid: string, body: Doc) {
      const members = await this.entryIds(ctx, uuid, body);
      if (members !== undefined) {
        const [row] = await ctx.tx.select({ groupId: processSteps.groupId }).from(processSteps).where(eq(processSteps.id, uuid));
        if (members.length || row?.groupId === uuid) await this.steps.setGroup(ctx, uuid, members);
      }
      const input = await this.editOf(ctx, uuid, body);
      if (Object.keys(input).some((x) => x !== 'reason')) await this.steps.update(ctx, uuid, input);
    }

    @Get()
    @RequirePermission(`${right}_read`)
    async list(@Auth() who: Principal, @Query() query: Doc) {
      const paging = oldPaging(query);
      const page = await readAs(this.db, who, async (ctx) => {
        const q = oldListQuery(query);
        const statuses = statusesFor(kind, typeof query.status === 'string' ? query.status : undefined, q.filter);
        // An entry's other steps only where the screen's filter takes their draft_child / complete_child
        const members = memberStatusesFor(kind, typeof query.status === 'string' ? query.status : undefined, q.filter);
        if (statuses && !statuses.length && !members?.length) return emptyPage(paging);
        const ask: Record<string, unknown> = { kinds: [kind], scopes: { [kind]: scopeOfAny(who, [stepRight(kind, 'read')]) } };
        // No plain step's status asked, only an entry's others': no plain step
        if (statuses) ask.status = statuses.length ? statuses.join(',') : 'none';
        if (members !== undefined) ask.memberStatuses = members;
        // The reports' days: made (date), or a die drawing's first sent (sendingDate; made when not sent yet)
        for (const [field, from, to] of [['date', 'fromDate', 'toDate'], ['createdAt', 'fromDate', 'toDate'], ['sendingDate', 'sentFrom', 'sentTo']] as const) {
          const c = conditionsOn(q.filter, field);
          const lo = dayIn(c.gte ?? c.gt ?? c.eq);
          const hi = dayIn(c.lte ?? c.lt ?? c.eq);
          if (lo) ask[from] = lo;
          if (hi) ask[to] = hi;
        }
        if (q.search) ask.q = q.search;
        // A column header's sort ("-jobCardNo.jobCardNo,-updatedAt": the header's is the first)
        const sort = typeof query.sort === 'string' ? query.sort.split(',')[0].trim() : '';
        if (sort) ask.sort = sort;
        const sheet = conditionsOn(q.filter, 'jobCardNo');
        const sheetRef = idIn(sheet.eq ?? sheet.in?.[0]);
        if (sheetRef) {
          const id = await platformId(ctx.tx, jobSheets, sheetRef).catch(() => null);
          if (!id) return emptyPage(paging);
          ask.jobSheetId = id;
        }
        const got = await this.steps.list(ctx, ask as never, paging);
        const data = got.data.length <= DETAILED
          ? await Promise.all((await this.steps.getMany(ctx, got.data.map((r) => (r as Doc).id as string))).map(async (x) => oldStep(await viewOf(ctx, x))))
          : got.data.map((r) => oldStep(rowView(r as Doc)));
        return { data, pagination: got.pagination };
      });
      return oldOk(`${k.listWord} fetched successfully`, mongoIds(page));
    }

    /** The kind's step(s) for a Job Sheet (jobCardNo: the sheet, as the current app's ref), then the form's fields on it */
    @Post()
    @RequirePermission(`${right}_create`)
    async create(@Auth() who: Principal, @Body() body: Doc) {
      const b = body || {};
      const doc = await runAs(this.db, who, async (ctx) => {
        const ref = idIn(b.jobCardNo ?? b.jobSheetId);
        if (!ref) throw new CompatError(400, 'Job Sheet No is required');
        const sheetId = await docOfType(ctx, ref, JS, 'Job Sheet not found');
        const sheet = await this.docs.get(ctx, sheetId);
        assertCan(who, stepRight(kind, 'create'), { companyId: sheet.companyId, plantId: sheet.plantId }, `make ${STEP_KINDS[kind].label.toLowerCase()} steps here`);
        const made = await this.steps.makeFromSheet(ctx, { jobSheetId: sheetId, kind, drawingType: b.drawingType ?? b.mode });
        const wantedArtwork = idIn(b.artWorkId ?? b.artworkId);
        const step = (wantedArtwork ? made.steps.find((s) => (s as Doc).artworkId && String((s as Doc).artworkId).replace(/-/g, '').startsWith(wantedArtwork.replace(/-/g, '').toLowerCase())) : null) ?? made.steps[0];
        if (!step) throw new CompatError(400, made.notes.join('; ') || `No ${k.words.toLowerCase()} is needed on this Job Sheet`);
        const id = (step as Doc).id as string;
        await this.save(ctx, id, b);
        return this.doc(ctx, id);
      });
      return oldOk(`${k.model} created successfully`, mongoIds(doc));
    }

    /** The Pending tab's cancel (PUT <path>/cancel-pending/:id with its reason) */
    @Put('cancel-pending/:id')
    @RequirePermission(`${right}_delete`)
    async cancelPending(@Auth() who: Principal, @Param('id') id: string, @Body() body: Doc) {
      const doc = await runAs(this.db, who, async (ctx) => {
        const uuid = await this.owned(ctx, who, id, 'delete');
        await this.steps.cancel(ctx, uuid, reasonIn(body || {}) ?? '');
        return this.doc(ctx, uuid);
      });
      return oldOk(`${k.words} pending task cancelled successfully`, mongoIds(doc));
    }

    @Get(':id')
    @RequirePermission(`${right}_read`)
    async get(@Auth() who: Principal, @Param('id') id: string) {
      const doc = await readAs(this.db, who, async (ctx) => this.doc(ctx, await this.owned(ctx, who, id, 'read')));
      return oldOk(`${k.model} fetched successfully`, mongoIds(doc));
    }

    /**
     * The edit; status 3 (the list's Cancel) cancels, except a draft: the Draft tab's Cancel throws the draft away (pending
     * again, as the current app does); the Cancelled Records' revoke (status 1, isRevoked) reinstates
     */
    @Put(':id')
    @RequirePermission(`${right}_update`)
    async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Doc) {
      const b = body || {};
      const cancel = Number(b.status) === 3 || Number(b.status) === 2;
      const revoke = b.isRevoked === true || b.isRevoked === 'true';
      const doc = await runAs(this.db, who, async (ctx) => {
        const uuid = cancel || revoke ? await this.owned(ctx, who, id, 'delete') : await this.owned(ctx, who, id, 'update');
        if (cancel && (await this.steps.head(ctx, uuid)).doc.status === 'draft') await this.steps.discardDraft(ctx, uuid, reasonIn(b) ?? '');
        else if (cancel) await this.steps.cancel(ctx, uuid, reasonIn(b) ?? '');
        else if (revoke) await this.steps.reinstate(ctx, uuid, reasonIn(b) ?? null);
        else {
          const input = await this.editOf(ctx, uuid, b);
          if (Object.keys(input).some((x) => x !== 'reason') || (await this.entryIds(ctx, uuid, b))?.length) {
            // Owner 2026-11-21: what a role's name used to allow is a right the server checks too
            const head = await this.steps.head(ctx, uuid);
            if (['done', 'approved', 'reused'].includes(head.doc.status) && !can(who, 'completedStep_edit')) {
              throw new CompatError(403, `${head.doc.label} is complete: it is changed by who may change completed steps (completedStep_edit)`);
            }
            const [had] = await ctx.tx.select({ designerId: processSteps.designerId }).from(processSteps).where(eq(processSteps.id, uuid)).limit(1);
            if (input.designerId && input.designerId !== who.userId && input.designerId !== had?.designerId && !can(who, 'designer_chooseAny')) {
              throw new CompatError(403, 'You may name only yourself as the designer (designer_chooseAny)');
            }
            await this.save(ctx, uuid, b);
          }
        }
        return this.doc(ctx, uuid);
      });
      return oldOk(cancel ? `${k.model} deleted successfully` : `${k.model} updated successfully`, mongoIds(doc));
    }

    /** The plate, block or die came in (or a repeat's, used again): finished, its tool into the Tool master */
    @Post(':id/mark-received')
    @RequirePermission(`${right}_update`)
    @HttpCode(200)
    async markReceived(@Auth() who: Principal, @Param('id') id: string, @Body() body: Doc) {
      const doc = await runAs(this.db, who, async (ctx) => {
        const uuid = await this.owned(ctx, who, id, 'update');
        // The vendor chosen on the page goes with it: a step that is done is not edited after
        const vendor = idIn((body || {}).vendorName);
        if (vendor) await this.steps.update(ctx, uuid, { supplierId: await platformId(ctx.tx, suppliers, vendor, 'Vendor not found') });
        await this.steps.markDone(ctx, uuid, { note: reasonIn(body || {}) });
        return this.doc(ctx, uuid);
      });
      return oldOk(`${k.model} marked received`, mongoIds(doc));
    }

    /**
     * The QC of what came in (owner 2026-12-26): { passed, rejected, fault: vendor | ours, note }. All passed: Ready;
     * some rejected: back to the vendor for a remake, whose mistake deciding whose stock it uses
     */
    @Post(':id/qc')
    @RequirePermission(`${right}_update`)
    @HttpCode(200)
    async qc(@Auth() who: Principal, @Param('id') id: string, @Body() body: Doc) {
      const b = body || {};
      const doc = await runAs(this.db, who, async (ctx) => {
        const uuid = await this.owned(ctx, who, id, 'update');
        await this.steps.qc(ctx, uuid, { passed: b.passed, rejected: b.rejected, fault: b.fault, note: b.note });
        return this.doc(ctx, uuid);
      });
      return oldOk(Number(b.rejected) > 0 ? `${k.model}: sent back for a remake` : `${k.model}: checked, ready`, mongoIds(doc));
    }

    /** The tool of a step finished in the old app, which made none: added, Ready */
    @Post(':id/add-tool')
    @RequirePermission(`${right}_update`)
    @HttpCode(200)
    async addTool(@Auth() who: Principal, @Param('id') id: string) {
      const doc = await runAs(this.db, who, async (ctx) => {
        const uuid = await this.owned(ctx, who, id, 'update');
        await this.steps.addTool(ctx, uuid);
        return this.doc(ctx, uuid);
      });
      return oldOk(`${k.model}: its tool is ready`, mongoIds(doc));
    }

    /** A wrong Received taken back, with its reason: a completed step, so by who may change completed steps */
    @Post(':id/undo-received')
    @RequirePermission(`${right}_update`)
    @HttpCode(200)
    async undoReceived(@Auth() who: Principal, @Param('id') id: string, @Body() body: Doc) {
      const doc = await runAs(this.db, who, async (ctx) => {
        const uuid = await this.owned(ctx, who, id, 'update');
        if (!can(who, 'completedStep_edit')) throw new CompatError(403, 'A step received is taken back by who may change completed steps (completedStep_edit)');
        await this.steps.undoDone(ctx, uuid, reasonIn(body || {}) ?? '');
        return this.doc(ctx, uuid);
      });
      return oldOk(`${k.model} no longer marked received`, mongoIds(doc));
    }

    /** Send Plate { vendorName, emailRecipients: { sendToVendor, sendToManual, manualEmail }, plateFileUrl, plateRequirements } */
    @Post(':id/send-plate')
    @RequirePermission(`${right}_update`)
    @HttpCode(200)
    async sendPlate(@Auth() who: Principal, @Param('id') id: string, @Body() body: Doc) {
      const b = body || {};
      const doc = await runAs(this.db, who, async (ctx) => {
        const uuid = await this.owned(ctx, who, id, 'update');
        const vendor = idIn(b.vendorName ?? b.supplierId);
        await this.steps.send(ctx, uuid, {
          ...(vendor ? { supplierId: await platformId(ctx.tx, suppliers, vendor, 'Vendor not found') } : {}),
          emailRecipients: b.emailRecipients as never, sendToVendor: b.sendToVendor as never, sendToManual: b.sendToManual as never, manualEmails: b.manualEmails as never,
          plateFileUrl: b.plateFileUrl as never, fileName: (b.fileName as string) ?? null, plateRequirements: (b.plateRequirements as string) ?? null,
        });
        return this.doc(ctx, uuid);
      });
      return oldOk('Plate sent to vendor successfully', mongoIds(doc));
    }
  }
  Object.defineProperty(CompatStepController, 'name', { value: `Compat${k.model}Controller` });
  return CompatStepController;
};

/** The die drawing's designer decision (approve / send back / reject after the vendor's response) */
@CompatController('die-drawing')
export class CompatDieDrawingActionsController {
  constructor(private readonly db: DbService, private readonly steps: ProcessStepsService) {}

  @Post(':id/designer-action')
  @RequirePermission('dieDrawing_update')
  @HttpCode(200)
  async designerAction(@Auth() who: Principal, @Param('id') id: string, @Body() body: Doc) {
    const b = body || {};
    const doc = await runAs(this.db, who, async (ctx) => {
      const uuid = await platformId(ctx.tx, processSteps, id, 'Die Drawing not found');
      const { kind, doc: d } = await this.steps.head(ctx, uuid);
      if (kind !== 'die_drawing') throw new CompatError(404, 'Die Drawing not found');
      assertCan(who, stepRight('die_drawing', 'update'), { companyId: d.companyId, plantId: d.plantId }, `work on ${d.label}`);
      await this.steps.review(ctx, uuid, { action: b.action as string, comments: (b.comments ?? b.remarks ?? null) as string | null, fileUrl: (b.fileUrl ?? null) as string | null, fileName: (b.fileName ?? null) as string | null });
      return oldStep(await viewOf(ctx, await this.steps.get(ctx, uuid)));
    });
    return oldOk(`Die Drawing marked as ${String(b.action ?? '')} successfully`, mongoIds(doc));
  }
}

/**
 * The vendor's attachment link the die drawing form builds (/api/public/download-vendor-attachment/<model>/<step id>/<n>):
 * the file is the vendor's response's own link (the platform keeps links, not files), so the link sends the browser
 * there. No sign-in, as the current app's; the step and the response are found by the step's id.
 */
@Controller('compat/api/public')
@UseFilters(CompatExceptionFilter)
@UseInterceptors(CompatStatusInterceptor)
export class CompatPublicStepController {
  @Public()
  @Get('download-vendor-attachment/:modelName/:docId/:responseIndex')
  async download() {
    // The old app's link to a file the vendor emailed: the file stayed on the old app's server (the move brought the
    // links, not the files); a reply on the platform's vendor page keeps its own link, which opens the file directly
    throw new CompatError(404, 'This file was kept on the old app\'s server and did not come with the move');
  }
}

export const STEP_CONTROLLERS: Type[] = [
  CompatDieDrawingActionsController, CompatPublicStepController,
  ...(['printing_plate', 'coating_plate', 'die_drawing', 'foils', 'emboss'] as StepKind[]).map(stepController),
];
