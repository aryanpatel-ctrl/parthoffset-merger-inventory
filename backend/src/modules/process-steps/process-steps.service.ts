import { optionNamesOf } from '../masters/process-option-views';
import { randomUUID } from 'node:crypto';
import { likeText } from '../../common/like';
import { Injectable } from '@nestjs/common';
import { and, AnyColumn, asc, desc, eq, ilike, inArray, isNull, notInArray, or, SQL, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { dateRangeOf, idsOf, ListFilterQuery, localDayOf, oneOf, onLocalDays, STATUS_ALIASES, statusesOf } from '../../common/list-filters';
import { statusCountsOf, TabCounts } from '../../common/list-counts';
import { paged, Paging, parsePaging } from '../../common/paging';
import { sortOf } from '../../common/list-sort';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { DocumentService } from '../../core/documents/documents.service';
import { nextStatus } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { OutboxService } from '../../core/events/outbox.service';
import { SettingsService } from '../../core/settings/settings.service';
import { Ctx } from '../../db/db.service';
import {
  changeLog, documents, items, processStepQc, processStepResponses, processStepReviews, processStepRounds, processSteps, processStepTokens, suppliers, tenants, tools, users,
} from '../../db/schema';
import { VendorStockService } from './vendor-stock.service';
import type { DrawingType, RoundSnapshot, StepDetails } from '../../db/schema/process-steps';
import { TOOL_KINDS } from '../masters/domain/production-masters';
import { idOf, optionalText } from '../../common/fields';
import { MachinesService } from '../masters/machines.service';
import { ProcessOptionsService } from '../masters/process-options.service';
import { SuppliersService } from '../masters/suppliers.service';
import { ToolsService } from '../masters/tools.service';
import { SheetArtworksRemoved, SheetCancelled, SheetCompleted } from '../production/job-sheet-hooks';
import { JobSheetService } from '../production/job-sheet.service';
import { inScope, DataScope } from '../../core/authz/data-scope';
import { SobService } from '../sales/sob.service';
import {
  assertKindAllows, CANCEL_BEFORE_SENT, checkDetails, checkFile, CLOSED_STATUSES, defaultDetails, designersIn, DRAFT_KINDS, drawingTypeOf, emailsOf, isRepeat, modesOf, needs, needsNone, normalDetails,
  piecesOf, platesForCoating, platesOf, NOT_SENT, plateStatusOf, qcOf, QC_FAULTS, stageOf, VENDOR_STOCK, recipientsOf, RecipientKind, REVIEW_ACTION, reviewOf, reusableTool, RowProcess, sidesOf, STEP_KINDS, StepKind, stepKindOf, toolForRepeat, withMode,
} from './domain/process-step-rules';
import { linkPathOf, newSecret } from './domain/tokens';
import { reuseBlockedWhy } from '../masters/domain/tool-cycle';
import { sobPrintSql } from '../sales/sob-views';

export const PS = 'PS';
export const PS_LINK_DAYS = 'process_steps.link_valid_days';
/** Business events a mailer sends from (the raw links are only in the first and in the sender's answer) */
export const PS_SEND_LINK = 'PS.send_link';
export const PS_RESPONSE = 'PS.response';
export const PS_REVIEW = 'PS.designer_action';

/** An edit; draft: true saves a foils or emboss step as a draft (not sent: the current app's foilsStatus / embossStatus "draft") */
/**
 * An edit; draft: true saves a foils or emboss step as a draft (not sent: the current app's foilsStatus / embossStatus
 * "draft"); complete: true finishes it (the forms' Complete: done, as Mark Received)
 */
export interface StepEditInput { supplierId?: string | null; machineId?: string | null; designerId?: string | null; details?: Record<string, unknown>; draft?: boolean; complete?: boolean; reason?: string }
/** The current app's send-plate body (emailRecipients, plateFileUrl, plateRequirements) or ours */
export interface SendInput {
  supplierId?: string | null;
  emailRecipients?: { sendToVendor?: boolean; sendToManual?: boolean; manualEmail?: string | string[] };
  sendToVendor?: boolean;
  sendToManual?: boolean;
  manualEmails?: string | string[];
  fileUrl?: string;
  plateFileUrl?: string;
  fileName?: string | null;
  requirements?: string | null;
  plateRequirements?: string | null;
  designerId?: string | null;
}
export interface ReviewInput { action?: string; decision?: string; comments?: string | null; fileUrl?: string | null; fileName?: string | null }
export interface ToolRegistration { code?: string; name?: string; productId?: string | null; ups?: number | null; dieType?: string | null; reference?: string | null; remark?: string | null; revision?: string | null }
/** What a link sent now is: who, which kind, where (raw token inside), until when */
export interface SentLink { email: string; kind: RecipientKind; linkPath: string; expiresAt: string }

const FIELDS = ['supplierId', 'machineId', 'designerId', 'details'] as const;
const CLOSED: string[] = [...CLOSED_STATUSES];
const NOT_SENT_YET: string[] = [...NOT_SENT];
const label = (s: string) => s.replace(/_/g, ' ');

type Sheet = Awaited<ReturnType<JobSheetService['get']>>;
type SheetsRead = ReturnType<ProcessStepsService['sheetsRead']>;
/** An artwork on the sheet, with what its SOB and order say for the steps */
export type SheetRow = RowProcess & {
  artworkId: string; artworkNumber: string; sobId: string; sobNumber: string; orderId: string; orderNumber: string; productId: string; productName: string;
  clientName: string; designNumber: string | null; repeat: boolean; ups: number;
};

/** The process step list's filters (the current app's Foils, Emboss, Die Drawing, Printing Plate and Coating Plate reports') */
/**
 * memberStatuses: the statuses an entry's other steps are listed in (the old team's tabs never show its draft_child /
 * complete_child records: []); left out, they are listed as any step
 */
export type ProcessStepListQuery = ListFilterQuery & {
  kind?: string; jobSheetId?: string; supplierId?: string; artworkId?: string; orderId?: string; plantId?: string; sentFrom?: string; sentTo?: string; memberStatuses?: string[];
};
/** A step that is in an entry but not its first step */
const isMember = () => sql`(${qualified(processSteps.groupId)} is not null and ${qualified(processSteps.groupId)} <> ${qualified(processSteps.id)})`;
/** The process approval reports' words: complete is done */
const STEP_STATUS_ALIASES = { ...STATUS_ALIASES, complete: 'done', completed: 'done', done: 'done' };
/** The process step list's tabs for its counts: a step's statuses (its kind's report: pending, complete is done, deleted is cancelled) */
export const STEP_TABS = ['pending', 'sent', 'viewed', 'responded', 'correction_required', 'rejected', 'drawing_approved', 'approved', 'done', 'reused', 'cancelled'] as const;

/**
 * Does the sheet row's SOB (b) ask for a step of the step's kind: needs() of the process step rules, in SQL (a printing
 * plate: a colour printed; a coating plate: a coating that needs its own plate; a die drawing: die cut, with emboss too;
 * foils: a side with foils; emboss: embossed, with die cut too). test/process-steps.test.ts holds the two together
 */
const needsSql = () => {
  const colour = (side: 'front' | 'back') => sobPrintSql.anyColour('b', side);
  const coatings = (side: 'front' | 'back') => sobPrintSql.coatingIds('b', side);
  const foils = (side: 'front' | 'back') => sobPrintSql.foils('b', side);
  return sql`(case ${processSteps.kind}
    when 'printing_plate' then ${colour('front')} or ${colour('back')}
    when 'coating_plate' then exists (select 1 from process_options po where po.kind = 'coating' and po.needs_plate and po.id::text in (${coatings('front')} union all ${coatings('back')}))
    when 'die_drawing' then b.die_cut or b.die_cut_emboss
    when 'foils' then ${foils('front')} or ${foils('back')}
    when 'emboss' then b.emboss or b.die_cut_emboss
    else false end)`;
};

/**
 * Whom a step names (owner decision 2026-10-31): a foils / emboss step its own ArtWork, SOB and order; a step of the
 * whole sheet only the artworks on it that need its kind (their SOBs and orders), in the sheet's order, as the step's
 * page (its rows) and every round sent
 */
const namedOf = (column: 'artwork_id' | 'sob_id' | 'order_id', own: AnyColumn) => sql`(case when ${own} is not null then array[${own}] else array(
  select r.${sql.raw(column)} from job_sheet_rows r join sales_order_bookings b on b.id = r.sob_id where r.sheet_id = ${qualified(processSteps.sheetId)} and ${needsSql()} order by r.line_no) end)`;
const numbersOf = (ids: SQL) => sql<string[]>`array(select d.number from unnest(${ids}) with ordinality x(id, n) join documents d on d.id = x.id order by x.n)`;

/**
 * What the current app's five process approval reports show of a step, beside the list's own fields (its Excel
 * export): the SOBs' reference ids, the orders' PO numbers and products (a foils / emboss step's own, a sheet's step those
 * of its rows that need it), the ArtWorks, SOBs and orders it names, the sheet's job size, the day it was first sent and
 * the designer's approval (or rejection) of a die drawing, a die drawing's type (auto / manual), the machine's plate size,
 * the plates (printing: front + back + extras; coating: its plates + extras), the extras' reasons, a coating plate's
 * colour (K when none is given) and the colours printed on each side of the sheet (process colours, then its Pantone
 * inks)
 */
const reportFields = () => {
  const ps = processSteps;
  const sobs = namedOf('sob_id', ps.sobId);
  const orders = namedOf('order_id', ps.orderId);
  const extras = sql`(${ps.details}->'extras')`;
  // A printing plate line's plates (extraPlatesIn of the rules): its quantity, a Pantone line's inks, a moved line's typed
  // number, else 1; a coating plate's extras their counts
  const extraCount = sql`(case ${ps.kind} when 'printing_plate' then (select coalesce(sum(case
      when (e->>'qty') ~ '^[0-9]+$' then (e->>'qty')::int
      when e->>'colour' = 'pantone' and jsonb_array_length(coalesce(e->'inkIds', '[]'::jsonb)) > 0 then jsonb_array_length(e->'inkIds')
      when trim(coalesce(e->>'detail', '')) ~ '^[0-9]{1,2}$' and trim(e->>'detail')::int >= 1 then trim(e->>'detail')::int
      else 1 end), 0) from jsonb_array_elements(coalesce(${extras}, '[]'::jsonb)) e)
    when 'coating_plate' then (select coalesce(sum((e->>'count')::int), 0) from jsonb_array_elements(coalesce(${extras}, '[]'::jsonb)) e) end)`;
  const colours = (side: 'front' | 'back') => {
    return sql<string[]>`(case when ${ps.kind} = 'printing_plate' then array(select q.x from (
        select v.x, v.o from (values ('C', 1, 'c'), ('M', 2, 'm'), ('Y', 3, 'y'), ('K', 4, 'k')) v(x, o, key)
          where exists (select 1 from job_sheet_rows r join sales_order_bookings b on b.id = r.sob_id where r.sheet_id = ${qualified(ps.sheetId)} and ${sobPrintSql.colour('b', side, sql.raw('v.key'))})
        union
        select i.name, 5 from job_sheet_rows r join sales_order_bookings b on b.id = r.sob_id cross join ${sobPrintSql.pantoneInkIds('b', side)} pid
          join items i on i.id = pid::uuid where r.sheet_id = ${qualified(ps.sheetId)}
      ) q order by q.o, q.x) else '{}'::text[] end)`;
  };
  return {
    createdOn: localDayOf(ps.createdAt, ps.companyId),
    artworkNumbers: numbersOf(namedOf('artwork_id', ps.artworkId)),
    sobNumbers: numbersOf(sobs),
    orderNumbers: numbersOf(orders),
    referenceIds: sql<string[]>`array(select distinct b.reference_id from sales_order_bookings b where b.id = any(${sobs}) and b.reference_id is not null order by 1)`,
    poNumbers: sql<string[]>`array(select distinct o.po_no from orders_received o where o.id = any(${orders}) and o.po_no is not null order by 1)`,
    productNames: sql<string[]>`array(select distinct p.name from orders_received o join products p on p.id = o.product_id where o.id = any(${orders}) order by 1)`,
    jobSize: sql<string | null>`(select s.job_size from job_sheets s where s.id = ${qualified(ps.sheetId)})`,
    firstSentOn: sql<string | null>`(case when exists (select 1 from process_step_rounds r where r.step_id = ${qualified(ps.id)}) then ${localDayOf(sql`(select min(r.sent_at) from process_step_rounds r where r.step_id = ${qualified(ps.id)})`, ps.companyId)} end)`,
    approvedOn: sql<string | null>`(case when exists (select 1 from process_step_reviews v where v.step_id = ${qualified(ps.id)} and v.decision in ('approved', 'rejected')) then ${localDayOf(sql`(select max(v.decided_at) from process_step_reviews v where v.step_id = ${qualified(ps.id)} and v.decision in ('approved', 'rejected'))`, ps.companyId)} end)`,
    // A die drawing's type (a step saved before it existed: auto)
    drawingType: sql<string | null>`(case when ${ps.kind} = 'die_drawing' then coalesce(${ps.details}->>'drawingType', 'auto') end)`,
    plateSize: sql<string | null>`(select (m.plate_length_mm::float8)::text || ' x ' || (m.plate_width_mm::float8)::text from machines m where m.id = ${qualified(ps.machineId)} and m.plate_length_mm is not null and m.plate_width_mm is not null)`,
    extraPlates: sql<number | null>`${extraCount}::int`,
    totalPlates: sql<number | null>`(case ${ps.kind} when 'printing_plate' then coalesce((${ps.details}->>'frontPlates')::int, 0) + coalesce((${ps.details}->>'backPlates')::int, 0) + ${extraCount}
      when 'coating_plate' then coalesce((${ps.details}->>'plates')::int, 0) + ${extraCount} end)::int`,
    extraReasons: sql<string[]>`(case when ${ps.kind} in ('printing_plate', 'coating_plate') then array(select distinct e->>'reason' from jsonb_array_elements(coalesce(${extras}, '[]'::jsonb)) e where e->>'reason' is not null order by 1) else '{}'::text[] end)`,
    colour: sql<string | null>`(case when ${ps.kind} = 'coating_plate' then upper(coalesce(nullif(trim(${ps.details}->>'colourCode'), ''), 'K')) end)`,
    frontColours: colours('front'),
    backColours: colours('back'),
  };
};

/**
 * Process steps (doc type PS, PS-{YYYY}-{####}): the five preparations of a Job Sheet in one document type, made from
 * the sheet by "send to process approval" per kind (foils and emboss one per ArtWork on it that has them), one open
 * per sheet, kind and ArtWork; linked Job Sheet → step (processed_as). Sent to a tooling vendor and / or typed
 * emails with the file and one tracking link per recipient (only their hashes kept; the mailer sends from a business
 * event); answered on the vendor's page (see ProcessStepLinksService); done, or a die drawing approved / sent back
 * by the designer after the response; cancelled and reinstated; a repeat order's die or block reused, and a new one
 * registered as a tool. A step never blocks production; a Job Sheet edit never revives or rewrites a cancelled one.
 */
@Injectable()
export class ProcessStepsService {
  constructor(
    private readonly docs: DocumentService,
    private readonly types: DocumentTypeRegistry,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly settings: SettingsService,
    private readonly sheets: JobSheetService,
    private readonly sobs: SobService,
    private readonly options: ProcessOptionsService,
    private readonly suppliers: SuppliersService,
    private readonly machines: MachinesService,
    private readonly tools: ToolsService,
    private readonly stock: VendorStockService,
  ) {}

  /** The sheet's artworks (or only the one asked) with their SOBs' process and orders' figures (now), read together */
  private async rowsOf(ctx: Ctx, sheet: Sheet, artworkId?: string | null): Promise<SheetRow[]> {
    const lines = artworkId ? sheet.rows.filter((r) => r.artworkId === artworkId) : sheet.rows;
    const sobs = new Map((await this.sobs.getMany(ctx, lines.map((r) => r.sobId))).map((x) => [x.id, x]));
    const coatings = [...new Set([...sobs.values()].flatMap((x) => [...x.front.coatingIds, ...x.back.coatingIds]))];
    const plate = await this.options.needingPlate(ctx, coatings);
    const plateNames = plate.size ? new Map((await this.options.getMany(ctx, [...plate])).map((o) => [o.id, o.name])) : new Map<string, string>();
    return lines.map((r) => {
      const sob = sobs.get(r.sobId);
      if (!sob) throw new DomainError('SOB not found', 404);
      const plateIds = [...new Set([...sob.front.coatingIds, ...sob.back.coatingIds].filter((c) => plate.has(c)))];
      return {
        artworkId: r.artworkId, artworkNumber: r.artworkNumber, sobId: r.sobId, sobNumber: r.sobNumber, orderId: r.orderId, orderNumber: r.orderNumber,
        productId: sob.order.productId, productName: r.productName, clientName: r.clientName, designNumber: sob.order.artworkNumber, repeat: sob.order.artworkKind === 'repeat',
        ups: r.ups, front: sob.front, back: sob.back, dieCut: sob.dieCut, emboss: sob.emboss, dieCutEmboss: sob.dieCutEmboss,
        plateCoating: { front: sob.front.coatingIds.some((c) => plate.has(c)), back: sob.back.coatingIds.some((c) => plate.has(c)) },
        plateCoatings: plateIds.map((id) => ({ id, name: plateNames.get(id) ?? id })),
      };
    });
  }

  /** The rows a step is for: its ArtWork's (foils, emboss), else every artwork on the sheet that needs its kind */
  private forStep(kind: StepKind, artworkId: string | null, rows: SheetRow[]) {
    return artworkId ? rows.filter((r) => r.artworkId === artworkId) : rows.filter((r) => needs(kind, r));
  }

  /** The open steps of a sheet of a kind (and ArtWork) */
  private async openOf(ctx: Ctx, sheetId: string, kind: StepKind, artworkId?: string | null) {
    return ctx.tx.select({ id: processSteps.id, number: documents.number, status: documents.status, artworkId: processSteps.artworkId }).from(processSteps)
      .innerJoin(documents, eq(documents.id, processSteps.id))
      .where(and(eq(processSteps.sheetId, sheetId), eq(processSteps.kind, kind), notInArray(documents.status, CLOSED),
        artworkId === undefined ? undefined : artworkId === null ? isNull(processSteps.artworkId) : eq(processSteps.artworkId, artworkId)));
  }

  /**
   * The steps of a sheet of a kind that are not cancelled (open or finished): a sheet has one per kind (a coating plate
   * one per coating, foils and emboss one per ArtWork). A finished one is kept: more plates are its extra plates
   */
  private async liveOf(ctx: Ctx, sheetId: string, kind?: StepKind) {
    return ctx.tx.select({
      id: processSteps.id, number: documents.number, status: documents.status, kind: processSteps.kind, artworkId: processSteps.artworkId, coatingId: processSteps.coatingId,
      groupId: processSteps.groupId, currentRound: processSteps.currentRound, details: processSteps.details,
    }).from(processSteps).innerJoin(documents, eq(documents.id, processSteps.id))
      .where(and(eq(processSteps.sheetId, sheetId), kind ? eq(processSteps.kind, kind) : undefined, sql`${documents.status} <> 'cancelled'`)).orderBy(asc(documents.createdAt), asc(documents.number));
  }

  /**
   * "Send to process approval" (the current app's, per kind): the sheet's step of this kind, or for foils and emboss
   * one per ArtWork on it that has them; an ArtWork with an open one keeps it (said in the notes). A repeat order's
   * die drawing, foils or emboss is made reused when its tool exists. The sheet is locked: one open step per key. A die
   * drawing's type (drawingType): auto unless said (manual)
   */
  async makeFromSheet(ctx: Ctx, input: { jobSheetId?: unknown; kind?: unknown; processType?: unknown; drawingType?: unknown; coatingPlates?: unknown }) {
    const kind = stepKindOf(input.kind ?? input.processType);
    if (input.coatingPlates !== undefined && input.coatingPlates !== null && kind !== 'coating_plate') throw new DomainError('Only a coating plate step has plates per coating', 422);
    if (input.drawingType !== undefined && input.drawingType !== null && kind !== 'die_drawing') throw new DomainError('Only a die drawing has a type (auto or manual)', 422);
    const drawingType = input.drawingType === undefined || input.drawingType === null ? undefined : drawingTypeOf(input.drawingType);
    const sheet = await this.sheets.locked(ctx, idOf(input.jobSheetId, 'Job Sheet'));
    if (sheet.status === 'cancelled') throw new DomainError(`${sheet.number} is cancelled: no process steps are made from it`, 409);
    const rows = await this.rowsOf(ctx, sheet);
    const wanted = rows.filter((r) => needs(kind, r));
    if (!wanted.length) throw new DomainError(needsNone(kind, sheet.number), 422);
    const coatingPlates = this.coatingPlatesAsked(kind, input.coatingPlates, wanted);
    // Open or finished: a sheet's step is made once (a cancelled one does not count)
    const live = await this.liveOf(ctx, sheet.id, kind);
    const what = STEP_KINDS[kind].label.toLowerCase();
    const made: string[] = [];
    const notes: string[] = [];
    if (kind === 'coating_plate') {
      // One step per coating that needs its own plate (the old team's Drip Off / UV Matte records); a step made before
      // 0329 is for all of the sheet's coatings
      const whole = live.find((o) => !o.coatingId);
      if (whole) throw new DomainError(`${sheet.number} already has ${whole.number} (${label(whole.status)}) for its ${what}s`, 409);
      const coatings = [...new Map(wanted.flatMap((r) => r.plateCoatings ?? []).map((c) => [c.id, c.name])).entries()];
      for (const [coatingId, name] of coatings) {
        const mine = live.find((o) => o.coatingId === coatingId);
        if (mine) notes.push(`${name} already has ${mine.number} (${label(mine.status)})`);
        else made.push(await this.make(ctx, sheet, kind, wanted.filter((r) => r.plateCoatings?.some((c) => c.id === coatingId)), null, notes, undefined, coatingPlates, coatingId));
      }
      if (!made.length) throw new DomainError(`Every coating on ${sheet.number} that needs a plate already has its step: ${notes.join('; ')}`, 409);
    } else if (!STEP_KINDS[kind].perArtwork) {
      if (live.length) throw new DomainError(`${sheet.number} already has ${live[0].number} (${label(live[0].status)}) for its ${what}`, 409);
      made.push(await this.make(ctx, sheet, kind, wanted, null, notes, drawingType, coatingPlates));
    } else {
      for (const r of wanted) {
        const mine = live.find((o) => o.artworkId === r.artworkId);
        if (mine) notes.push(`${r.artworkNumber} already has ${mine.number} (${label(mine.status)})`);
        else made.push(await this.make(ctx, sheet, kind, [r], r, notes));
      }
      if (!made.length) throw new DomainError(`Every artwork on ${sheet.number} with ${what} already has its step: ${notes.join('; ')}`, 409);
    }
    const steps = [];
    for (const id of made) steps.push(await this.get(ctx, id));
    return { steps, notes };
  }

  /**
   * The plates asked per coating on Move to Process (the old team's popup, 1-9 each): { <coating id>: plates } or a list
   * of { id, plates }; only a coating plate step, only the sheet's own coatings that need a plate
   */
  private coatingPlatesAsked(kind: StepKind, raw: unknown, rows: SheetRow[]): Record<string, number> | undefined {
    if (raw === undefined || raw === null) return undefined;
    if (kind !== 'coating_plate') throw new DomainError('Only a coating plate step has plates per coating', 422);
    const own = new Map(rows.flatMap((r) => r.plateCoatings ?? []).map((c) => [c.id, c.name]));
    const pairs: [unknown, unknown][] = Array.isArray(raw) ? raw.map((x) => [(x as Record<string, unknown>)?.id, (x as Record<string, unknown>)?.plates])
      : typeof raw === 'object' ? Object.entries(raw as Record<string, unknown>) : [];
    const out: Record<string, number> = {};
    for (const [id, plates] of pairs) {
      const key = String(id ?? '').toLowerCase();
      const name = own.get(key);
      if (!name) throw new DomainError('A coating asked is not one of this sheet\'s coatings that need a plate', 422);
      out[key] = platesForCoating(plates, name);
    }
    return out;
  }

  private async make(ctx: Ctx, sheet: Sheet, kind: StepKind, rows: SheetRow[], artwork: SheetRow | null, notes: string[], drawingType?: DrawingType, coatingPlates?: Record<string, number>, coatingId?: string) {
    const id = randomUUID();
    const plate = kind === 'printing_plate' || kind === 'coating_plate';
    // The sheet's machine, when it is still active (an inactive machine stays on old steps, never on a new one)
    const linked = plate && sheet.machineId ? await this.machines.get(ctx, sheet.machineId) : null;
    const machine = linked?.status === 1 ? linked : null;
    const details = defaultDetails(kind, rows, { drawingType, coatingPlates, coatingId });
    await this.docs.register(ctx, { id, docType: PS, companyId: sheet.companyId, plantId: sheet.plantId, from: { id: sheet.id, relation: 'processed_as' } });
    await ctx.tx.insert(processSteps).values({
      id, tenantId: ctx.tenantId, companyId: sheet.companyId, plantId: sheet.plantId, kind, sheetId: sheet.id, artworkId: artwork?.artworkId ?? null, sobId: artwork?.sobId ?? null,
      orderId: artwork?.orderId ?? null, machineId: machine?.id ?? null, coatingId: coatingId ?? null, details, createdBy: ctx.userId,
    });
    const toolKind = STEP_KINDS[kind].tool;
    // Only a repeat order (every order of the step) looks for its tool
    if (toolKind && rows.every((r) => r.repeat)) {
      const candidates = await this.tools.activeFor(ctx, toolKind, { productIds: rows.map((r) => r.productId), artworkNumbers: rows.map((r) => r.designNumber ?? '') });
      const { tool, why } = reusableTool(toolKind, candidates, rows, rows.reduce((t, r) => t + r.ups, 0));
      const doc = await this.docs.get(ctx, id);
      if (tool) {
        // Its block reused: a repeat (foils: each side with foils; emboss); a die drawing has no mode
        await ctx.tx.update(processSteps).set({ toolId: tool.id, details: withMode(details, 'repeat') }).where(eq(processSteps.id, id));
        await this.docs.transition(ctx, { id, action: 'reuse', reason: `Repeat order: ${TOOL_KINDS[toolKind].label} ${tool.code} reused` });
        notes.push(`${doc.label}: repeat order, ${TOOL_KINDS[toolKind].label} ${tool.code} reused`);
      } else if (why) {
        notes.push(`${doc.label}: ${why}`);
      }
    }
    return id;
  }

  /** The step's row, its document, its rounds (oldest first) and the latest of them */
  private async state(ctx: Ctx, id: string) {
    const [row] = await ctx.tx.select().from(processSteps).where(eq(processSteps.id, id)).limit(1);
    if (!row) throw new DomainError('Process step not found', 404);
    const doc = await this.docs.get(ctx, id);
    const rounds = await ctx.tx.select().from(processStepRounds).where(eq(processStepRounds.stepId, id)).orderBy(asc(processStepRounds.roundNo));
    return { row: { ...row, kind: row.kind as StepKind, details: normalDetails(row.details) }, doc, rounds, current: rounds.at(-1) ?? null };
  }

  /** Steps on a process step are taken one at a time: its row locked */
  private async locked(ctx: Ctx, id: string) {
    const res = await ctx.tx.execute(sql`select id from process_steps where id = ${id} for update`);
    if (!res.rows.length) throw new DomainError('Process step not found', 404);
    return this.state(ctx, id);
  }

  /** Refused now, before anything is written, when the lifecycle does not allow the step from its status */
  private allowed(st: Awaited<ReturnType<ProcessStepsService['state']>>, action: string, reason?: string) {
    nextStatus(this.types.get(PS).lifecycle, st.doc.status, action, st.doc.label, reason);
  }

  /** Kind and organisation of a step, for the rights (the controller checks them for the sheet's plant) */
  async head(ctx: Ctx, id: string) {
    const [row] = await ctx.tx.select({ kind: processSteps.kind, sheetId: processSteps.sheetId }).from(processSteps).where(eq(processSteps.id, id)).limit(1);
    if (!row) throw new DomainError('Process step not found', 404);
    const doc = await this.docs.get(ctx, id);
    return { kind: row.kind as StepKind, sheetId: row.sheetId, doc };
  }

  private async checkUsers(ctx: Ctx, ids: (string | null)[], what: string) {
    const wanted = [...new Set(ids.filter((x): x is string => !!x))];
    if (!wanted.length) return;
    const found = new Set((await ctx.tx.select({ id: users.id }).from(users).where(inArray(users.id, wanted))).map((u) => u.id));
    const missing = wanted.find((u) => !found.has(u));
    if (missing) throw new DomainError(`${what}: there is no user ${missing}`, 422);
  }

  private optionalId(value: unknown, what: string): string | null {
    return value === null || value === '' ? null : idOf(value, what);
  }

  /**
   * Its vendor, machine (a plate's), designer and own details, while open. A foils side's or an emboss step's mode (new
   * or repeat) is set before the step is sent. draft: true saves a foils or emboss step as a draft (pending → draft,
   * the current app's Draft; owner decision 2026-10-31): it stays a draft until it is sent, reused or cancelled
   */
  async update(ctx: Ctx, id: string, input: StepEditInput) {
    const st = await this.locked(ctx, id);
    const { row, doc } = st;
    if (CLOSED.includes(doc.status)) {
      // A plate received (done) still takes extra plates: a plate damaged on the press is made again (the old team's
      // Extra Plate entries); nothing else of it changes until its receipt is taken back
      const plate = row.kind === 'printing_plate' || row.kind === 'coating_plate';
      const extrasOnly = plate && doc.status === 'done' && input.supplierId === undefined && input.machineId === undefined && input.designerId === undefined
        && !input.draft && !input.complete && (input.details === undefined || (!!input.details && typeof input.details === 'object' && Object.keys(input.details).every((k) => k === 'extras')));
      if (!extrasOnly) {
        throw new DomainError(plate && doc.status === 'done'
          ? `${doc.label} is received: only its extra plates are added now. Take the receipt back (Undo) to change the rest`
          : `${doc.label} is ${doc.status}: it can't be edited`, 409);
      }
    }
    if (input.draft !== undefined && input.draft !== true) throw new DomainError('draft: true saves the step as a draft (else leave it out)', 422);
    if (input.complete !== undefined && input.complete !== true) throw new DomainError('complete: true finishes the step (else leave it out)', 422);
    if (input.complete && input.draft) throw new DomainError('A step is saved as a draft or completed, not both', 422);
    if (input.complete) this.allowed(st, 'mark_done');
    const toDraft = input.draft === true && doc.status !== 'draft';
    if (input.draft === true) {
      if (!DRAFT_KINDS.includes(row.kind)) throw new DomainError(`Only a foils or emboss step is saved as a draft: ${doc.label} is a ${STEP_KINDS[row.kind].label.toLowerCase()} step`, 422);
      if (toDraft) this.allowed(st, 'save_draft');
    }
    const after: Record<(typeof FIELDS)[number], unknown> = { ...row };
    if (input.supplierId !== undefined) {
      after.supplierId = this.optionalId(input.supplierId, 'vendor');
      if (after.supplierId && after.supplierId !== row.supplierId) await this.suppliers.vendor(ctx, after.supplierId as string);
    }
    if (input.machineId !== undefined) {
      if (row.kind !== 'printing_plate' && row.kind !== 'coating_plate') throw new DomainError('Only a plate is made for a machine', 422);
      after.machineId = this.optionalId(input.machineId, 'machine');
      if (after.machineId && after.machineId !== row.machineId) {
        const m = await this.machines.get(ctx, after.machineId as string);
        if (m.status !== 1) throw new DomainError(`Machine ${m.code} (${m.name}) is inactive`, 422);
      }
    }
    if (input.designerId !== undefined) {
      after.designerId = this.optionalId(input.designerId, 'designer');
      await this.checkUsers(ctx, [after.designerId as string | null], 'The designer');
    }
    if (input.details !== undefined) {
      if (typeof input.details !== 'object' || input.details === null || Array.isArray(input.details)) throw new DomainError('The details are an object', 422);
      // An emboss step's kinds: Master › Process Options › Emboss type
      const embossTypes = row.details?.kind === 'emboss' && input.details && 'types' in input.details ? await optionNamesOf(ctx, 'emboss_type') : [];
      after.details = checkDetails(row.details, input.details, embossTypes);
      if (modesOf(after.details as StepDetails) !== modesOf(row.details) && !NOT_SENT_YET.includes(doc.status)) {
        throw new DomainError(`${doc.label} is ${label(doc.status)}: its mode (new or repeat) is set before it is sent`, 409);
      }
      await this.checkUsers(ctx, designersIn(after.details as StepDetails), 'The details\' designer');
    }
    const changes = diff(row, after, [...FIELDS]);
    if (changes.length) {
      await ctx.tx.update(processSteps).set({ ...Object.fromEntries(FIELDS.map((f) => [f, after[f]])), updatedAt: new Date() }).where(eq(processSteps.id, id));
      await this.audit.record(ctx, { docType: PS, docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    }
    if (toDraft) await this.docs.transition(ctx, { id, action: 'save_draft' });
    // An entry's other steps follow its vendor, designer and mode (the old team's sibling sync), and its draft
    if (row.groupId === id) await this.membersFollow(ctx, id);
    if (input.complete) return this.markDone(ctx, id, { note: optionalText(input.reason, 'Reason') });
    // Its pieces, extra plates or vendor changed: our stock at the vendor follows
    await this.stock.syncStep(ctx, id);
    return this.get(ctx, id);
  }

  /** The other steps of an entry (group): every step whose group is this main step, but the main itself */
  private async membersOf(ctx: Ctx, mainId: string) {
    return ctx.tx.select({ id: processSteps.id, status: documents.status, number: documents.number }).from(processSteps).innerJoin(documents, eq(documents.id, processSteps.id))
      .where(and(eq(processSteps.groupId, mainId), sql`${processSteps.id} <> ${mainId}`)).orderBy(asc(documents.number));
  }

  /**
   * An entry's other steps take its vendor, designer and mode, and its status: pending with it, draft while it is a
   * draft or with the vendor, done once it is done (the old team's draft_child / complete_child)
   */
  private async membersFollow(ctx: Ctx, mainId: string, reason?: string) {
    const main = await this.state(ctx, mainId);
    const members = await this.membersOf(ctx, mainId);
    for (const m of members) {
      const st = await this.locked(ctx, m.id);
      const details = withMode(st.row.details, main.row.details.kind === st.row.details.kind ? (isRepeat(main.row.details) ? 'repeat' : 'new') : 'new');
      const after = { ...st.row, supplierId: main.row.supplierId, designerId: main.row.designerId, details };
      const changes = diff(st.row, after, ['supplierId', 'designerId', 'details']);
      if (changes.length) {
        await ctx.tx.update(processSteps).set({ supplierId: after.supplierId, designerId: after.designerId, details, updatedAt: new Date() }).where(eq(processSteps.id, m.id));
        await this.audit.record(ctx, { docType: PS, docId: m.id, action: 'update', changes, reason: `With ${main.doc.label}` });
      }
      const want = main.doc.status === 'pending' ? 'pending' : CLOSED.includes(main.doc.status) ? 'done' : 'draft';
      const why = reason ?? `With ${main.doc.label}`;
      const doneNow = want === 'done' && NOT_SENT_YET.includes(st.doc.status);
      if (want === 'draft' && st.doc.status === 'pending') await this.docs.transition(ctx, { id: m.id, action: 'group_draft', reason: why });
      else if (doneNow) {
        await this.docs.transition(ctx, { id: m.id, action: 'group_done', reason: why });
      } else if (want === 'draft' && st.doc.status === 'done') await this.docs.transition(ctx, { id: m.id, action: 'group_undo', reason: why });
      else if (want === 'pending' && st.doc.status === 'draft') await this.docs.transition(ctx, { id: m.id, action: 'group_leave', reason: why });
      // Its QC is the entry's (owner 2026-12-26): its tool Ready with the entry's first step's
      const qcState = want === 'done' ? main.row.qcState : null;
      if (st.row.qcState !== qcState) await ctx.tx.update(processSteps).set({ qcState, updatedAt: new Date() }).where(eq(processSteps.id, m.id));
      if (want === 'done' && qcState !== 'waiting' && (doneNow || st.row.qcState === 'waiting')) await this.toolFromStep(ctx, m.id);
    }
  }

  /**
   * One foils or emboss entry of several Job Sheets' steps (the old team's selectedEmbossIds / selectedFoilIds): the
   * main step and the others, all of its kind, plant, not sent and not finished, none in another entry. Steps taken out
   * of the entry are on their own again (a draft one pending). The others follow the main (membersFollow)
   */
  async setGroup(ctx: Ctx, mainId: string, memberIds: string[]) {
    const main = await this.locked(ctx, mainId);
    if (!DRAFT_KINDS.includes(main.row.kind)) throw new DomainError(`Only foils and emboss steps are put together in one entry: ${main.doc.label} is a ${STEP_KINDS[main.row.kind].label.toLowerCase()} step`, 422);
    const wanted = [...new Set(memberIds.filter((m) => m !== mainId))];
    for (const m of wanted) {
      const st = await this.locked(ctx, m);
      if (st.row.kind !== main.row.kind) throw new DomainError(`${st.doc.label} is a ${STEP_KINDS[st.row.kind].label.toLowerCase()} step: ${main.doc.label} takes ${STEP_KINDS[main.row.kind].label.toLowerCase()} steps`, 422);
      if (st.row.plantId !== main.row.plantId) throw new DomainError(`${st.doc.label} is another plant's`, 422);
      if (st.row.groupId && st.row.groupId !== mainId) throw new DomainError(`${st.doc.label} is already in another entry`, 409);
      if (st.row.groupId !== mainId && !NOT_SENT_YET.includes(st.doc.status)) throw new DomainError(`${st.doc.label} is ${label(st.doc.status)}: only a pending or draft step joins an entry`, 409);
    }
    if (wanted.length && !NOT_SENT_YET.includes(main.doc.status) && main.row.groupId !== mainId) throw new DomainError(`${main.doc.label} is ${label(main.doc.status)}: steps are put together before it is sent`, 409);
    const before = (await this.membersOf(ctx, mainId)).map((m) => m.id);
    const out = before.filter((m) => !wanted.includes(m));
    for (const m of out) await this.leaveGroup(ctx, m, `Taken out of ${main.doc.label}`);
    const added = wanted.filter((m) => !before.includes(m));
    if (added.length || (wanted.length && main.row.groupId !== mainId)) {
      await ctx.tx.update(processSteps).set({ groupId: mainId, updatedAt: new Date() }).where(inArray(processSteps.id, [mainId, ...added]));
      for (const m of added) await this.audit.record(ctx, { docType: PS, docId: m, action: 'update', changes: [{ field: 'groupId', from: null, to: mainId }], reason: `Put with ${main.doc.label}` });
      if (main.row.groupId !== mainId) await this.audit.record(ctx, { docType: PS, docId: mainId, action: 'update', changes: [{ field: 'groupId', from: null, to: mainId }], reason: `${added.length + 1} steps in one entry` });
    }
    if (!wanted.length && main.row.groupId === mainId) await ctx.tx.update(processSteps).set({ groupId: null, updatedAt: new Date() }).where(eq(processSteps.id, mainId));
    if (wanted.length) await this.membersFollow(ctx, mainId);
    return this.get(ctx, mainId);
  }

  /** A step out of its entry: on its own again; a draft one (it was a draft with the entry) pending */
  private async leaveGroup(ctx: Ctx, id: string, reason: string) {
    const st = await this.locked(ctx, id);
    if (!st.row.groupId) return;
    await ctx.tx.update(processSteps).set({ groupId: null, updatedAt: new Date() }).where(eq(processSteps.id, id));
    await this.audit.record(ctx, { docType: PS, docId: id, action: 'update', changes: [{ field: 'groupId', from: st.row.groupId, to: null }], reason });
    if (st.doc.status === 'draft' && st.row.groupId !== id) await this.docs.transition(ctx, { id, action: 'group_leave', reason });
  }

  /** An entry broken up (its draft thrown away, the main cancelled): every step on its own again */
  private async ungroup(ctx: Ctx, mainId: string, reason: string) {
    for (const m of await this.membersOf(ctx, mainId)) await this.leaveGroup(ctx, m.id, reason);
    await ctx.tx.update(processSteps).set({ groupId: null }).where(eq(processSteps.id, mainId));
  }

  /** What goes out with a round: the sheet, the rows the step is for, the machine, the colours and the step's details then */
  private async snapshotOf(ctx: Ctx, row: Awaited<ReturnType<ProcessStepsService['state']>>['row']): Promise<RoundSnapshot> {
    const sheet = await this.sheets.get(ctx, row.sheetId);
    const rows = this.forStep(row.kind, row.artworkId, await this.rowsOf(ctx, sheet));
    const machine = row.machineId ? await this.machines.get(ctx, row.machineId) : null;
    let sides: RoundSnapshot['sides'] = null;
    if (row.kind === 'printing_plate') {
      const s = sidesOf(rows);
      const ids = [...new Set([...s.front.pantoneInkIds, ...s.back.pantoneInkIds])];
      const inks = ids.length ? await ctx.tx.select({ id: items.id, name: items.name }).from(items).where(inArray(items.id, ids)) : [];
      const named = (x: typeof s.front) => ({ c: x.c, m: x.m, y: x.y, k: x.k, pantoneInks: x.pantoneInkIds.map((i) => inks.find((n) => n.id === i)?.name ?? i) });
      sides = { front: named(s.front), back: named(s.back) };
    }
    return {
      kind: row.kind, sheetNumber: sheet.number, jobSize: sheet.jobSize, paperName: sheet.paperName, sheetQuantity: sheet.sheetQuantity,
      machine: machine ? { name: machine.name, plateType: machine.plateType, plateLengthMm: machine.plateLengthMm, plateWidthMm: machine.plateWidthMm, gripperMm: machine.gripperMm } : null,
      rows: rows.map((r) => ({ artworkNumber: r.artworkNumber, designNumber: r.designNumber, sobNumber: r.sobNumber, productName: r.productName, ups: r.ups })),
      sides, details: row.details,
    };
  }

  private async tenantCode(ctx: Ctx) {
    const [t] = await ctx.tx.select({ code: tenants.code }).from(tenants).where(eq(tenants.id, ctx.tenantId)).limit(1);
    return t.code;
  }

  private async revoke(ctx: Ctx, where: SQL, reason: string) {
    await ctx.tx.update(processStepTokens).set({ revokedAt: new Date(), revokedReason: reason }).where(and(where, isNull(processStepTokens.revokedAt)));
  }

  /**
   * Send to the vendor (the current app's Send Plate): to a supplier with the tooling role (its email) and / or typed
   * emails, as ticked; with the file (a plate's or die drawing's a CDR or PDF) and the requirements. A new round, its
   * details frozen; one link per recipient valid for the company's days; the earlier links withdrawn. Only this makes
   * a step sent (with no one ticked: sent with no email and no link, the vendor told another way). The links come back to the sender and in the event; only their hashes
   * are kept.
   */
  async send(ctx: Ctx, id: string, input: SendInput) {
    const st = await this.locked(ctx, id);
    this.allowed(st, 'send');
    const { row, doc } = st;
    // A repeat reuses a block made before: nothing is made, nothing is sent (the current app hides Send for a repeat)
    if (isRepeat(row.details)) {
      throw new DomainError(row.kind === 'die_drawing'
        ? `${doc.label} is a repeat: the die of ${row.details.kind === 'die_drawing' && row.details.reference ? row.details.reference : 'the earlier job'} is used again, nothing is sent. Mark it received, or set it to new to send it to a vendor`
        : `${doc.label} is a repeat: its block is reused, not made. Choose the block (reuse), or set the mode to new to send it to a vendor`, 409);
    }
    if (row.groupId && row.groupId !== id) throw new DomainError(`${doc.label} goes with its entry: send the entry's first step`, 409);
    const ticked = input.emailRecipients ?? {};
    const sendToVendor = (input.sendToVendor ?? ticked.sendToVendor) === true;
    const sendToManual = (input.sendToManual ?? ticked.sendToManual) === true;
    const supplierId = input.supplierId === undefined ? row.supplierId : this.optionalId(input.supplierId, 'vendor');
    const vendor = supplierId ? await this.suppliers.vendor(ctx, supplierId) : null;
    const recipients = recipientsOf({ sendToVendor, vendor, sendToManual, manualEmails: emailsOf(input.manualEmails ?? ticked.manualEmail) });
    const file = checkFile(row.kind, input.fileUrl ?? input.plateFileUrl, input.fileName);
    const requirements = optionalText(input.requirements === undefined ? input.plateRequirements : input.requirements, 'The requirements', 2000);
    const designerId = input.designerId === undefined ? row.designerId ?? ctx.userId : this.optionalId(input.designerId, 'designer');
    await this.checkUsers(ctx, [designerId], 'The designer');

    // Sent again: the earlier round's links stop
    await this.revoke(ctx, eq(processStepTokens.stepId, id), 'withdrawn');
    const roundNo = row.currentRound + 1;
    const snapshot = await this.snapshotOf(ctx, row);
    const [round] = await ctx.tx.insert(processStepRounds).values({
      tenantId: ctx.tenantId, stepId: id, roundNo, supplierId: vendor?.id ?? null, supplierName: vendor?.name ?? null, ...file, requirements, snapshot, sentBy: ctx.userId,
    }).returning({ id: processStepRounds.id });
    const { value: days } = await this.settings.get<number>(ctx, PS_LINK_DAYS, { companyId: row.companyId, plantId: row.plantId });
    const expiresAt = new Date(Date.now() + days * 864e5);
    const issued = recipients.map((r) => ({ ...r, secret: newSecret() }));
    if (issued.length) await ctx.tx.insert(processStepTokens).values(issued.map((r) => ({ tenantId: ctx.tenantId, stepId: id, roundId: round.id, kind: r.kind, email: r.email, tokenHash: r.secret.hash, expiresAt })));
    const after = { ...row, supplierId: vendor?.id ?? null, designerId, ...file, requirements, currentRound: roundNo };
    await ctx.tx.update(processSteps).set({ supplierId: after.supplierId, designerId, ...file, requirements, currentRound: roundNo, updatedAt: new Date() }).where(eq(processSteps.id, id));
    await this.audit.record(ctx, {
      docType: PS, docId: id, action: 'update',
      changes: [...diff(row, after, ['supplierId', 'designerId', 'fileUrl', 'fileName', 'requirements', 'currentRound']), { field: 'sent', from: null, to: { round: roundNo, recipients: recipients.map((r) => `${r.email} (${r.kind})`) } }],
    });
    await this.docs.transition(ctx, { id, action: 'send' });
    // Its pieces out of our stock at the vendor (owner 2026-12-26), when we keep some there
    await this.stock.syncStep(ctx, id);

    const code = await this.tenantCode(ctx);
    const links: SentLink[] = issued.map((r) => ({ email: r.email, kind: r.kind, linkPath: linkPathOf(code, r.secret.raw), expiresAt: expiresAt.toISOString() }));
    await this.outbox.publish(ctx, {
      type: PS_SEND_LINK, docType: PS, docId: id,
      payload: {
        number: doc.label, kind: row.kind, kindLabel: STEP_KINDS[row.kind].label, round: roundNo, roundId: round.id, sheetNumber: snapshot.sheetNumber,
        products: snapshot.rows.map((r) => r.productName), sobNumbers: snapshot.rows.map((r) => r.sobNumber), vendorName: vendor?.name ?? null, ...file, requirements,
        recipients: links, notifyInternal: true,
      },
    });
    return { step: await this.get(ctx, id), links };
  }

  /** Finished (the plate, block or die came in), sent through the app or ordered by phone */
  async markDone(ctx: Ctx, id: string, input: { note?: string | null }) {
    const st = await this.locked(ctx, id);
    if (st.row.groupId && st.row.groupId !== id) throw new DomainError(`${st.doc.label} goes with its entry: mark the entry's first step received`, 409);
    const note = optionalText(input.note, 'Note', 500);
    await this.docs.transition(ctx, { id, action: 'mark_done', reason: note ?? undefined });
    // Received goes to QC (owner 2026-12-26: Details > Sent > Received > QC > Ready): its tool is Ready once checked. A
    // repeat makes nothing new (the die or block of an earlier job): nothing to check
    const qcState = isRepeat(st.row.details) ? 'passed' : 'waiting';
    await ctx.tx.update(processSteps).set({ qcState, updatedAt: new Date() }).where(eq(processSteps.id, id));
    if (qcState === 'passed') await this.toolFromStep(ctx, id);
    const [g] = await ctx.tx.select({ groupId: processSteps.groupId }).from(processSteps).where(eq(processSteps.id, id));
    if (g.groupId === id) await this.membersFollow(ctx, id);
    // Received by phone without a send: its pieces out of our stock now
    await this.stock.syncStep(ctx, id, { askedNow: true });
    return this.get(ctx, id);
  }

  /** A step's tool To inspect (new with the setting on, or brought back into use) is Ready once its QC passed */
  private async readyAfterQc(ctx: Ctx, stepId: string, label: string) {
    const [t] = await ctx.tx.select({ id: tools.id, condition: tools.condition }).from(processSteps).innerJoin(tools, eq(tools.id, processSteps.toolId)).where(eq(processSteps.id, stepId)).limit(1);
    if (t?.condition === 'inspect') await this.tools.move(ctx, t.id, 'inspect_ok', { note: `${label}: passed its QC` });
  }

  /** The pieces a received step's QC checks: a remake's rejected pieces, else every piece the step has made */
  private async qcPieces(ctx: Ctx, row: { id: string; details: StepDetails; currentRound: number }) {
    const [last] = await ctx.tx.select({ roundNo: processStepQc.roundNo, rejected: processStepQc.rejected }).from(processStepQc)
      .where(and(eq(processStepQc.stepId, row.id), isNull(processStepQc.cancelledAt))).orderBy(desc(processStepQc.decidedAt)).limit(1);
    if (last && last.rejected > 0 && last.roundNo < row.currentRound) return last.rejected;
    return Math.max(1, piecesOf(row.details));
  }

  /**
   * The QC of what came in (owner 2026-12-26): the pieces passed and rejected. All passed: Ready, its tool into the
   * Tool master. Some rejected: whose mistake and what is wrong, and they go back to the vendor for a remake (a new
   * round; the step is Sent again, received and checked again). The vendor's mistake: it remakes from its own, our stock
   * at the vendor stays; ours: the remake is taken from our stock there
   */
  async qc(ctx: Ctx, id: string, input: { passed?: unknown; rejected?: unknown; fault?: unknown; note?: unknown }) {
    const st = await this.locked(ctx, id);
    const { row, doc } = st;
    if (row.groupId && row.groupId !== id) throw new DomainError(`${doc.label} goes with its entry: check the entry's first step`, 409);
    if (doc.status !== 'done' || row.qcState !== 'waiting') {
      throw new DomainError(doc.status === 'done' ? `${doc.label} is checked already (Ready)` : `${doc.label} is ${label(doc.status)}: it is checked once it is received`, 409);
    }
    const pieces = await this.qcPieces(ctx, row);
    const q = qcOf(pieces, input);
    await ctx.tx.insert(processStepQc).values({ tenantId: ctx.tenantId, stepId: id, roundNo: row.currentRound, pieces, ...q, decidedBy: ctx.userId });
    const piece = VENDOR_STOCK[row.kind].piece;
    const words = (n: number) => `${n} ${piece}${n === 1 ? '' : 's'}`;
    if (!q.rejected) {
      await ctx.tx.update(processSteps).set({ qcState: 'passed', updatedAt: new Date() }).where(eq(processSteps.id, id));
      await this.audit.record(ctx, { docType: PS, docId: id, action: 'update', changes: [{ field: 'QC', from: 'waiting', to: `passed: ${words(q.passed)}` }], reason: q.note ?? undefined });
      await this.toolFromStep(ctx, id);
      if (row.groupId === id) await this.membersFollow(ctx, id);
      // The QC was its inspection: its tool (and its entry's) Ready, not To inspect
      for (const s of [id, ...(row.groupId === id ? (await this.membersOf(ctx, id)).map((m) => m.id) : [])]) await this.readyAfterQc(ctx, s, doc.label);
      return this.get(ctx, id);
    }
    // The rejected pieces back to the vendor: a new round with what is wrong, nothing emailed (a remake is asked by phone)
    const roundNo = row.currentRound + 1;
    const fault = QC_FAULTS[q.fault as keyof typeof QC_FAULTS];
    const requirements = `Remake ${words(q.rejected)} (${fault.toLowerCase()}): ${q.note}`.slice(0, 2000);
    const [prev] = await ctx.tx.select({ supplierName: processStepRounds.supplierName }).from(processStepRounds).where(and(eq(processStepRounds.stepId, id), eq(processStepRounds.roundNo, row.currentRound))).limit(1);
    const vendor = row.supplierId ? await this.suppliers.get(ctx, row.supplierId) : null;
    await ctx.tx.insert(processStepRounds).values({
      tenantId: ctx.tenantId, stepId: id, roundNo, supplierId: row.supplierId, supplierName: vendor?.name ?? prev?.supplierName ?? null,
      fileUrl: row.fileUrl ?? '', fileName: row.fileName, requirements, snapshot: await this.snapshotOf(ctx, row), sentBy: ctx.userId,
    });
    await ctx.tx.update(processSteps).set({ currentRound: roundNo, qcState: null, updatedAt: new Date() }).where(eq(processSteps.id, id));
    await this.audit.record(ctx, { docType: PS, docId: id, action: 'update', changes: [{ field: 'QC', from: 'waiting', to: `${words(q.passed)} passed, ${words(q.rejected)} rejected: ${fault}` }, { field: 'currentRound', from: row.currentRound, to: roundNo }], reason: q.note ?? undefined });
    await this.docs.transition(ctx, { id, action: 'qc_reject', reason: requirements });
    if (row.groupId === id) await this.membersFollow(ctx, id, `${doc.label}: sent back for a remake`);
    await this.stock.syncStep(ctx, id);
    return this.get(ctx, id);
  }

  /**
   * The tool a received step made goes into the Tool master by itself (owner 2026-11-19: the plate, die or block, coded
   * with the step's number), so a repeat order finds it and the work order sees it ready. A sheet with several products
   * (an old ganged sheet, from before one product a Job Sheet on 2026-12-02): the first product's, the order its work
   * order makes, the others named in its remark (the Tools page changes it). The one it made before (its Received taken
   * back) comes back active
   */
  private async toolFromStep(ctx: Ctx, id: string) {
    const { row, doc } = await this.state(ctx, id);
    const toolKind = STEP_KINDS[row.kind].tool;
    if (!toolKind || row.toolId) return;
    const [before] = await ctx.tx.select({ id: tools.id, status: tools.status }).from(tools).where(eq(tools.sourceStepId, id)).limit(1);
    if (before) {
      if (before.status !== 1) await this.tools.setStatus(ctx, before.id, 1, `${doc.label} received again`);
      await ctx.tx.update(processSteps).set({ toolId: before.id, updatedAt: new Date() }).where(eq(processSteps.id, id));
      return;
    }
    const { sheet, rows } = await this.stepRows(ctx, row);
    if (!rows.length) return;
    // A code taken by hand already: left to the Tools page
    const [taken] = await ctx.tx.select({ id: tools.id }).from(tools).where(and(eq(tools.kind, toolKind), sql`lower(${tools.code}) = lower(${doc.label})`)).limit(1);
    if (taken) return;
    const others = [...new Set(rows.filter((r) => r.productId !== rows[0].productId).map((r) => r.productName))];
    // Shared: it prints the whole sheet, every product's UPS
    const shared = others.length ? { productId: rows[0].productId, ups: rows.reduce((t, r) => t + r.ups, 0), remark: `Shared on ${sheet.number} with ${others.join(', ')}`.slice(0, 500) } : {};
    // A block (foils, emboss) is the ArtWork's, whatever the sheet prints at a time; a plate or die is the sheet's layout
    await this.registerTool(ctx, id, { code: doc.label as string, ...shared, ...(STEP_KINDS[row.kind].perArtwork ? { ups: null } : {}) });
  }

  /**
   * A step finished before its tool was made by itself (a job moved from the old app): its tool added now, Ready, as a
   * step that passed its QC (2026-12-30: 260919-E's die said Ready, but its Die-cut had no tool to run with)
   */
  async addTool(ctx: Ctx, id: string) {
    const { row, doc } = await this.locked(ctx, id);
    if (!['done', 'approved'].includes(doc.status) || row.qcState === 'waiting') throw new DomainError(`${doc.label} is not ready yet: its tool is added once it is received and checked`, 409);
    if (row.toolId) throw new DomainError(`${doc.label} has its tool already`, 409);
    await this.toolFromStep(ctx, id);
    if (!(await this.state(ctx, id)).row.toolId) throw new DomainError(`A tool with the code ${doc.label} is in Master › Tools already`, 409);
    await this.readyAfterQc(ctx, id, doc.label as string);
    return this.get(ctx, id);
  }

  /**
   * A wrong Received taken back, with a reason: not once its tool is kept (registered by hand, or reused by another step).
   * The production check (a job running or complete with it) was the removed Job Card's (2026-12-24): manufacturing is
   * built again step by step
   */
  async undoDone(ctx: Ctx, id: string, reason: string) {
    const { sheet, st } = await this.sheetThenStep(ctx, id);
    const { row, doc } = st;
    this.allowed(st, row.currentRound ? 'undo_done' : 'undo_done_unsent', reason);
    if (row.groupId && row.groupId !== id) throw new DomainError(`${doc.label} goes with its entry: take back the entry's first step`, 409);
    // Taken back only where it could be made again: its sheet not cancelled, its ArtWork still on it, no other step open for it
    if (sheet.status === 'cancelled') throw new DomainError(`Can't take back ${doc.label}: ${sheet.number} is cancelled`, 409);
    if (row.artworkId && !sheet.rows.some((r) => r.artworkId === row.artworkId)) {
      const aw = await this.docs.get(ctx, row.artworkId);
      throw new DomainError(`Can't take back ${doc.label}: ${aw.label} is no longer on ${sheet.number}`, 409);
    }
    const other = await this.otherOpen(ctx, row);
    if (other) throw new DomainError(`Can't take back ${doc.label}: ${other.number} (${label(other.status)}) is already open for it`, 409);
    if (row.toolId) {
      // The tool it made by itself goes back out of use with it, unless another step reused it since
      const [t] = await ctx.tx.select({ id: tools.id, code: tools.code, sourceStepId: tools.sourceStepId }).from(tools).where(eq(tools.id, row.toolId));
      const reused = await ctx.tx.select({ id: processSteps.id }).from(processSteps).where(and(eq(processSteps.toolId, row.toolId), sql`${processSteps.id} <> ${id}`)).limit(1);
      if (t?.sourceStepId !== id || reused.length) throw new DomainError(`Can't take back ${doc.label}: its tool ${t?.code ?? ''} is ${reused.length ? 'reused by another step' : 'registered'}`.replace(/ {2}/g, ' '), 409);
      await ctx.tx.update(processSteps).set({ toolId: null }).where(eq(processSteps.id, id));
      await this.tools.setStatus(ctx, t.id, 0, `${doc.label}: its Received taken back`);
    }
    await this.docs.transition(ctx, { id, action: row.currentRound ? await this.undoActionOf(ctx, id, row.currentRound) : 'undo_done_unsent', reason });
    // Its QC of this receipt goes with it (a rejection of an earlier round stays: that remake was asked for)
    await ctx.tx.update(processStepQc).set({ cancelledAt: new Date(), cancelReason: `Received taken back: ${reason}`.slice(0, 500) })
      .where(and(eq(processStepQc.stepId, id), eq(processStepQc.roundNo, row.currentRound), eq(processStepQc.rejected, 0), isNull(processStepQc.cancelledAt)));
    await ctx.tx.update(processSteps).set({ qcState: null, updatedAt: new Date() }).where(eq(processSteps.id, id));
    if (row.groupId === id) await this.membersFollow(ctx, id, `${doc.label}: its Received taken back`);
    await this.stock.syncStep(ctx, id);
    return this.get(ctx, id);
  }

  /** Where a sent step goes back to when its Received is taken back: its drawing approved, answered on its last round, opened, or sent */
  private async undoActionOf(ctx: Ctx, id: string, roundNo: number): Promise<'undo_done' | 'undo_done_viewed' | 'undo_done_responded' | 'undo_done_approved'> {
    const [round] = await ctx.tx.select({ id: processStepRounds.id }).from(processStepRounds).where(and(eq(processStepRounds.stepId, id), eq(processStepRounds.roundNo, roundNo))).limit(1);
    if (!round) return 'undo_done';
    const [review] = await ctx.tx.select({ decision: processStepReviews.decision }).from(processStepReviews).where(eq(processStepReviews.roundId, round.id)).orderBy(desc(processStepReviews.decidedAt)).limit(1);
    if (review?.decision === 'approved') return 'undo_done_approved';
    const [answered] = await ctx.tx.select({ id: processStepResponses.id }).from(processStepResponses).where(eq(processStepResponses.roundId, round.id)).limit(1);
    if (answered) return 'undo_done_responded';
    const [opened] = await ctx.tx.select({ id: processStepTokens.id }).from(processStepTokens).where(and(eq(processStepTokens.roundId, round.id), sql`${processStepTokens.openedAt} is not null`)).limit(1);
    return opened ? 'undo_done_viewed' : 'undo_done';
  }

  /**
   * The designer's decision on a die drawing (the current app's designer action), only after the vendor's response:
   * Approved (the drawing: the die is received and checked next), Need Corrections or Rejected (with comments; sent again next). Kept once per round; the vendor
   * and the CC hear of it through an event.
   */
  async review(ctx: Ctx, id: string, input: ReviewInput) {
    const st = await this.locked(ctx, id);
    const { row, doc, current } = st;
    assertKindAllows(row.kind, 'review', doc.label);
    // After the vendor's response; a decision may be changed until it is approved (the old team's designer action)
    if (!['responded', 'correction_required', 'rejected'].includes(doc.status) || !current) throw new DomainError(`The designer decides on ${doc.label} only after the vendor's response (it is ${label(doc.status)})`, 409);
    const decision = reviewOf(input.action ?? input.decision);
    const comments = optionalText(input.comments, 'Comments', 2000);
    this.allowed(st, REVIEW_ACTION[decision], comments ?? undefined);
    const file = input.fileUrl ? checkFile('die_drawing', input.fileUrl, input.fileName) : null;
    await ctx.tx.insert(processStepReviews).values({ tenantId: ctx.tenantId, stepId: id, roundId: current.id, decision, comments, fileUrl: file?.fileUrl ?? null, decidedBy: ctx.userId });
    await this.docs.transition(ctx, { id, action: REVIEW_ACTION[decision], reason: comments ?? undefined });
    await ctx.tx.update(processSteps).set({ updatedAt: new Date() }).where(eq(processSteps.id, id));
    // Approved is the drawing only (owner 2026-12-26: every tool has its own Received and QC): the vendor makes the die,
    // which is marked received, checked, and then goes into the Tool master
    const to = await ctx.tx.select({ email: processStepTokens.email, kind: processStepTokens.kind }).from(processStepTokens).where(eq(processStepTokens.roundId, current.id)).orderBy(asc(processStepTokens.createdAt));
    await this.outbox.publish(ctx, {
      type: PS_REVIEW, docType: PS, docId: id,
      payload: { number: doc.label, round: current.roundNo, decision, comments, fileUrl: file?.fileUrl ?? null, sheetNumber: current.snapshot.sheetNumber, vendorName: current.supplierName, recipients: to },
    });
    return this.get(ctx, id);
  }

  /** The rows a step is for, now (for its UPS and the products a tool is for) */
  private async stepRows(ctx: Ctx, row: { kind: StepKind; sheetId: string; artworkId: string | null }) {
    const sheet = await this.sheets.get(ctx, row.sheetId);
    return { sheet, rows: this.forStep(row.kind, row.artworkId, await this.rowsOf(ctx, sheet)) };
  }

  /** A reusable tool chosen for a pending die drawing, foils or emboss step (no vendor needed): of its kind, active, at its UPS */
  async reuse(ctx: Ctx, id: string, input: { toolId?: string; reason?: string | null }) {
    const st = await this.locked(ctx, id);
    const { row, doc } = st;
    assertKindAllows(row.kind, 'tool', doc.label);
    this.allowed(st, 'reuse');
    const toolKind = STEP_KINDS[row.kind].tool as NonNullable<(typeof STEP_KINDS)[StepKind]['tool']>;
    const tool = await this.tools.get(ctx, idOf(input.toolId, 'tool'));
    if (tool.kind !== toolKind) throw new DomainError(`${tool.code} is a ${tool.kindLabel.toLowerCase()}: ${doc.label} needs a ${TOOL_KINDS[toolKind].label.toLowerCase()}`, 422);
    if (tool.status !== 1) throw new DomainError(`${TOOL_KINDS[toolKind].label} ${tool.code} is inactive`, 422);
    // The tool cycle (0330): a damaged tool is blocked until repaired and inspected again
    const blocked = reuseBlockedWhy(tool.code, tool.condition);
    if (blocked) throw new DomainError(blocked, 409);
    const { rows } = await this.stepRows(ctx, row);
    const ups = rows.reduce((t, r) => t + r.ups, 0);
    if (tool.ups !== null && tool.ups !== ups) throw new DomainError(`${tool.code} has ${tool.ups} UPS and ${doc.label} prints ${ups}`, 422);
    const reason = optionalText(input.reason, 'Reason', 500);
    // Reused: a repeat (foils: each side with foils; emboss)
    const details = withMode(row.details, 'repeat');
    await ctx.tx.update(processSteps).set({ toolId: tool.id, details, updatedAt: new Date() }).where(eq(processSteps.id, id));
    const changes = diff(row, { ...row, details }, ['details']);
    if (changes.length) await this.audit.record(ctx, { docType: PS, docId: id, action: 'update', changes, reason: `${TOOL_KINDS[toolKind].label} ${tool.code} reused` });
    await this.docs.transition(ctx, { id, action: 'reuse', reason: `${TOOL_KINDS[toolKind].label} ${tool.code} reused${reason ? `: ${reason}` : ''}` });
    return this.get(ctx, id);
  }

  /** The other open step of the same sheet, kind and ArtWork, if any (a step reinstated or taken back to pending must be the only one) */
  private async otherOpen(ctx: Ctx, row: { id: string; sheetId: string; kind: StepKind; artworkId: string | null }) {
    return (await this.openOf(ctx, row.sheetId, row.kind, row.artworkId)).find((o) => o.id !== row.id) ?? null;
  }

  /** The sheet first, then the step: the order every step that needs both takes them */
  private async sheetThenStep(ctx: Ctx, id: string) {
    const [head] = await ctx.tx.select({ sheetId: processSteps.sheetId }).from(processSteps).where(eq(processSteps.id, id)).limit(1);
    if (!head) throw new DomainError('Process step not found', 404);
    const sheet = await this.sheets.locked(ctx, head.sheetId);
    return { sheet, st: await this.locked(ctx, id) };
  }

  /** A new tool after all (the reused one won't do): back to pending, the tool taken off; only while no other step of its key is open */
  async makeNew(ctx: Ctx, id: string, reason?: string | null) {
    const { st } = await this.sheetThenStep(ctx, id);
    const { row, doc } = st;
    assertKindAllows(row.kind, 'tool', doc.label);
    this.allowed(st, 'make_new');
    const other = await this.otherOpen(ctx, row);
    if (other) throw new DomainError(`Can't take ${doc.label} back: ${other.number} (${label(other.status)}) is already open for it`, 409);
    // A new block after all: new again
    const details = withMode(row.details, 'new');
    await ctx.tx.update(processSteps).set({ toolId: null, details, updatedAt: new Date() }).where(eq(processSteps.id, id));
    await this.audit.record(ctx, {
      docType: PS, docId: id, action: 'update', changes: [{ field: 'toolId', from: row.toolId, to: null }, ...diff(row, { ...row, details }, ['details'])], reason: optionalText(reason, 'Reason', 500),
    });
    await this.docs.transition(ctx, { id, action: 'make_new', reason: optionalText(reason, 'Reason', 500) ?? undefined });
    return this.get(ctx, id);
  }

  /**
   * A draft thrown away (the Draft tab's Cancel; the current app reverts a draft to pending, owner decision 2026-11-02):
   * the work is still to do, so the step is pending again, its vendor taken off and its own details back to what a new
   * step starts with; the designer stays, as the current app keeps it. The reason is in its history
   */
  async discardDraft(ctx: Ctx, id: string, reason: string) {
    const { sheet, st } = await this.sheetThenStep(ctx, id);
    const { row } = st;
    this.allowed(st, 'discard_draft', reason);
    const rows = this.forStep(row.kind, row.artworkId, await this.rowsOf(ctx, sheet));
    const after = { ...row, supplierId: null, details: rows.length ? defaultDetails(row.kind, rows) : row.details };
    await ctx.tx.update(processSteps).set({ supplierId: null, details: after.details, updatedAt: new Date() }).where(eq(processSteps.id, id));
    await this.audit.record(ctx, { docType: PS, docId: id, action: 'update', changes: diff(row, after, ['supplierId', 'details']), reason: optionalText(reason, 'Reason', 500) });
    await this.docs.transition(ctx, { id, action: 'discard_draft', reason });
    // The old team's draft cancel reverts the whole entry to pending; a step of an entry leaves it
    if (row.groupId === id) await this.ungroup(ctx, id, `${st.doc.label}'s draft thrown away: ${reason}`);
    else if (row.groupId) await ctx.tx.update(processSteps).set({ groupId: null }).where(eq(processSteps.id, id));
    return this.get(ctx, id);
  }

  private async cancelLocked(ctx: Ctx, id: string, reason: string) {
    const [g] = await ctx.tx.select({ groupId: processSteps.groupId }).from(processSteps).where(eq(processSteps.id, id));
    if (g?.groupId === id) await this.ungroup(ctx, id, `Its entry's first step cancelled: ${reason}`);
    else if (g?.groupId) await ctx.tx.update(processSteps).set({ groupId: null }).where(eq(processSteps.id, id));
    await this.docs.transition(ctx, { id, action: 'cancel', reason });
    await this.revoke(ctx, eq(processStepTokens.stepId, id), 'cancelled');
    await ctx.tx.update(processSteps).set({ cancelReason: reason.trim(), updatedAt: new Date() }).where(eq(processSteps.id, id));
    // What it took of our stock at the vendor goes back
    await this.stock.syncStep(ctx, id);
  }

  /** Cancelled with a reason from any open status (the current app's cancel-pending); every link stops */
  async cancel(ctx: Ctx, id: string, reason: string) {
    const st = await this.locked(ctx, id);
    if (CANCEL_BEFORE_SENT.includes(st.row.kind) && !NOT_SENT_YET.includes(st.doc.status) && !CLOSED.includes(st.doc.status)) {
      throw new DomainError(`${st.doc.label} is ${label(st.doc.status)}: a ${STEP_KINDS[st.row.kind].label.toLowerCase()} step is cancelled only before it is sent`, 409);
    }
    await this.cancelLocked(ctx, id, reason);
    return this.get(ctx, id);
  }

  /**
   * A cancelled step back to pending (the current app's revoke): only while its sheet is not cancelled, its ArtWork
   * still on it, and no other step of the same sheet, kind and ArtWork is open. Its earlier links stay withdrawn.
   */
  async reinstate(ctx: Ctx, id: string, reason?: string | null) {
    const { sheet, st } = await this.sheetThenStep(ctx, id);
    const { row, doc } = st;
    this.allowed(st, 'reinstate');
    if (sheet.status === 'cancelled') throw new DomainError(`Can't reinstate ${doc.label}: ${sheet.number} is cancelled`, 409);
    if (row.artworkId && !sheet.rows.some((r) => r.artworkId === row.artworkId)) {
      const aw = await this.docs.get(ctx, row.artworkId);
      throw new DomainError(`Can't reinstate ${doc.label}: ${aw.label} is no longer on ${sheet.number}`, 409);
    }
    // A sheet's step is made once: any other one not cancelled (open or finished) holds it
    const other = (await this.liveOf(ctx, row.sheetId, row.kind)).find((o) => o.id !== id && o.artworkId === row.artworkId && (row.kind !== 'coating_plate' || !o.coatingId || !row.coatingId || o.coatingId === row.coatingId)) ?? null;
    if (other) throw new DomainError(`Can't reinstate ${doc.label}: ${other.number} (${label(other.status)}) is the ${STEP_KINDS[row.kind].label.toLowerCase()} step${row.artworkId ? ' of its ArtWork' : ''} on ${sheet.number}`, 409);
    // Back to the status it had (the old team's previousStatus): pending or a draft as it was; one that was with the
    // vendor is sent (its links stay withdrawn: send it again for a new one). A moved step whose status is not known: pending
    const [last] = await ctx.tx.select({ changes: changeLog.changes }).from(changeLog).where(and(eq(changeLog.docId, id), eq(changeLog.action, 'cancel'))).orderBy(sql`${changeLog.seq} desc`).limit(1);
    const before = ((last?.changes ?? []) as { field: string; from: unknown }[]).find((c) => c.field === 'status')?.from;
    const why = optionalText(reason, 'Reason', 500) ?? undefined;
    if (typeof before === 'string' && before !== 'cancelled' && before !== 'pending') {
      await this.docs.restore(ctx, { id, reason: why ?? 'Reinstated', to: (b) => (b === 'draft' ? 'draft' : row.currentRound > 0 ? 'sent' : 'pending') });
    } else await this.docs.transition(ctx, { id, action: 'reinstate', reason: why });
    await ctx.tx.update(processSteps).set({ cancelReason: null, updatedAt: new Date() }).where(eq(processSteps.id, id));
    return this.get(ctx, id);
  }

  /**
   * The tool a step made, registered (a die drawing's offset die, a foils or emboss step's block),
   * once: its code given now; for the step's product (said when the sheet has several), its design number, the
   * round's vendor, the UPS it printed. Later repeat orders reuse it.
   */
  async registerTool(ctx: Ctx, id: string, input: ToolRegistration) {
    const { row, doc, current } = await this.locked(ctx, id);
    assertKindAllows(row.kind, 'tool', doc.label);
    // approved: a die finished before its Received and QC came (2026-12-26)
    if (!['done', 'approved'].includes(doc.status)) throw new DomainError(`${doc.label} is ${label(doc.status)}: its tool is registered once it is done`, 409);
    if (row.toolId) {
      const [t] = await ctx.tx.select({ code: tools.code }).from(tools).where(eq(tools.id, row.toolId));
      throw new DomainError(`${doc.label} already has its tool ${t.code}`, 409);
    }
    const toolKind = STEP_KINDS[row.kind].tool as NonNullable<(typeof STEP_KINDS)[StepKind]['tool']>;
    const { sheet, rows } = await this.stepRows(ctx, row);
    const products = [...new Set(rows.map((r) => r.productId))];
    const productId = input.productId ? idOf(input.productId, 'product') : products.length === 1 ? products[0] : null;
    if (!productId) throw new DomainError(`${sheet.number} has several products: say which one the ${TOOL_KINDS[toolKind].label.toLowerCase()} is for (productId)`, 422);
    const at = rows.find((r) => r.productId === productId);
    if (!at) throw new DomainError(`That product is not on ${doc.label}`, 422);
    const name = input.name ?? `${TOOL_KINDS[toolKind].label} for ${at.productName}`.slice(0, 100);
    const tool = await this.tools.create(ctx, {
      kind: toolKind, code: input.code, name, productId, artworkNumber: at.designNumber, supplierId: current?.supplierId ?? row.supplierId,
      ups: input.ups === undefined ? rows.filter((r) => r.productId === productId).reduce((t, r) => t + r.ups, 0) : input.ups,
      dieType: input.dieType, reference: input.reference === undefined && row.details.kind === 'die_drawing' ? row.details.reference : input.reference, remark: input.remark,
      // A die by its drawing revision (the PDF): the designer's last revision, else the rounds it was sent in
      revision: input.revision !== undefined ? input.revision : row.details.kind === 'die_drawing'
        ? (row.details.revisions.length ? `Rev ${row.details.revisions[row.details.revisions.length - 1].revisionNo}` : row.currentRound ? `Rev ${row.currentRound}` : null) : null,
    }, id);
    await ctx.tx.update(processSteps).set({ toolId: tool.id, updatedAt: new Date() }).where(eq(processSteps.id, id));
    await this.audit.record(ctx, { docType: PS, docId: id, action: 'update', changes: [{ field: 'toolId', from: null, to: tool.id }], reason: `${TOOL_KINDS[toolKind].label} ${tool.code} registered` });
    return { step: await this.get(ctx, id), tool };
  }

  /**
   * ArtWorks taken off a Job Sheet (production's hook, in its transaction, the sheet locked): their open foils and
   * emboss steps are cancelled, with why, in the current app's words (jobSheetPreparation.service: "Artwork removed
   * from Job Sheet <its number>"; the step is its ArtWork's). Closed and cancelled steps are left as they are.
   */
  async artworksRemoved(ctx: Ctx, e: SheetArtworksRemoved) {
    const open = await ctx.tx.select({ id: processSteps.id }).from(processSteps).innerJoin(documents, eq(documents.id, processSteps.id))
      .where(and(eq(processSteps.sheetId, e.sheetId), inArray(processSteps.artworkId, e.artworkIds), notInArray(documents.status, CLOSED))).orderBy(asc(processSteps.id));
    for (const s of open) {
      await this.locked(ctx, s.id);
      await this.cancelLocked(ctx, s.id, `Artwork removed from Job Sheet ${e.sheetNumber}`);
    }
  }

  /**
   * A Job Sheet cancelled (production's hook, in its transaction): its open steps are cancelled with it, whatever their
   * status (a block with the vendor too: taken back with the vendor), in the old team's words. Finished steps stay
   */
  async sheetCancelled(ctx: Ctx, e: SheetCancelled) {
    const open = (await this.liveOf(ctx, e.sheetId)).filter((s) => !CLOSED.includes(s.status));
    for (const s of open) {
      await this.locked(ctx, s.id);
      const [still] = await ctx.tx.select({ status: documents.status }).from(documents).where(eq(documents.id, s.id));
      if (still && !CLOSED.includes(still.status)) await this.cancelLocked(ctx, s.id, `Job Sheet ${e.sheetNumber} cancelled: ${e.reason}`.slice(0, 500));
    }
  }

  /**
   * A Job Sheet completed again after a change (the old team's sheet stays editable after Move to Process, and its steps
   * follow it): for every kind already moved to process, an artwork or coating that needs it now gets its step; an open
   * step not sent yet that the sheet no longer needs is cancelled, with why; a printing plate not sent yet takes the new
   * plate counts, a foils step not sent yet the SOB's foils. A step sent or finished is kept as it is
   */
  async sheetCompleted(ctx: Ctx, e: SheetCompleted) {
    const live = await this.liveOf(ctx, e.sheetId);
    const sheet = await this.sheets.get(ctx, e.sheetId);
    const why = `No longer needed on ${sheet.number} after its change`;
    // The steps a change of the sheet cancelled come back when it needs them again; one cancelled by hand does not
    const cancelled = await ctx.tx.select({ kind: processSteps.kind, artworkId: processSteps.artworkId, coatingId: processSteps.coatingId, reason: processSteps.cancelReason }).from(processSteps)
      .innerJoin(documents, eq(documents.id, processSteps.id)).where(and(eq(processSteps.sheetId, e.sheetId), eq(documents.status, 'cancelled'))).orderBy(asc(documents.createdAt));
    const followed = cancelled.filter((c) => c.reason === why);
    // The last cancelled step of a key (kind, ArtWork, coating) was cancelled by hand: it is not made again by itself
    const byHand = (kind: string, artworkId: string | null, coatingId: string | null) => {
      const last = cancelled.filter((c) => c.kind === kind && c.artworkId === artworkId && c.coatingId === coatingId).at(-1);
      return !!last && last.reason !== why;
    };
    if (!live.length && !followed.length) return;
    await this.sheets.locked(ctx, e.sheetId);
    const rows = await this.rowsOf(ctx, sheet);
    const notes: string[] = [];
    const unsent = (s: (typeof live)[number]) => NOT_SENT_YET.includes(s.status) && (!s.groupId || s.groupId === s.id);
    for (const kind of [...new Set([...live, ...followed].map((s) => s.kind as StepKind))]) {
      const mine = live.filter((s) => s.kind === kind);
      const wanted = rows.filter((r) => needs(kind, r));
      if (STEP_KINDS[kind].perArtwork) {
        for (const s of mine) if (unsent(s) && !wanted.some((r) => r.artworkId === s.artworkId)) await this.cancelStep(ctx, s.id, why);
        // An ArtWork new on the sheet (the kind moved to process for the sheet), or one its change had taken off
        const anyLive = mine.length > 0;
        for (const r of wanted) {
          if (mine.some((s) => s.artworkId === r.artworkId) || byHand(kind, r.artworkId, null)) continue;
          if (anyLive || followed.some((f) => f.kind === kind && f.artworkId === r.artworkId)) await this.make(ctx, sheet, kind, [r], r, notes);
        }
        if (kind === 'foils') {
          for (const s of mine.filter(unsent)) {
            const r = wanted.find((x) => x.artworkId === s.artworkId);
            const d = s.details as StepDetails;
            if (!r || d.kind !== 'foils') continue;
            const fresh = defaultDetails('foils', [r]);
            if (fresh.kind !== 'foils') continue;
            const next = { ...d, front: { ...d.front, on: fresh.front.on, colours: fresh.front.colours }, back: { ...d.back, on: fresh.back.on, colours: fresh.back.colours } };
            await this.followSheet(ctx, s.id, d, next, sheet.number);
          }
        }
      } else if (kind === 'coating_plate') {
        const needed = new Map(wanted.flatMap((r) => r.plateCoatings ?? []).map((c) => [c.id, c.name]));
        for (const s of mine) if (unsent(s) && s.coatingId && !needed.has(s.coatingId)) await this.cancelStep(ctx, s.id, why);
        if (!wanted.length) for (const s of mine) if (unsent(s) && !s.coatingId) await this.cancelStep(ctx, s.id, why);
        if (!mine.some((s) => !s.coatingId)) {
          for (const [coatingId] of needed) if (!mine.some((s) => s.coatingId === coatingId) && !byHand(kind, null, coatingId)) await this.make(ctx, sheet, kind, wanted.filter((r) => r.plateCoatings?.some((c) => c.id === coatingId)), null, notes, undefined, undefined, coatingId);
        }
      } else {
        // The sheet's step its change had cancelled, needed again
        if (!mine.length && wanted.length && followed.some((f) => f.kind === kind) && !byHand(kind, null, null)) await this.make(ctx, sheet, kind, wanted, null, notes);
        for (const s of mine) {
          if (!unsent(s)) continue;
          if (!wanted.length) { await this.cancelStep(ctx, s.id, why); continue; }
          const d = s.details as StepDetails;
          if (kind === 'printing_plate' && d.kind === 'printing_plate') {
            const sides = sidesOf(wanted);
            await this.followSheet(ctx, s.id, d, { ...d, frontPlates: platesOf(sides.front), backPlates: platesOf(sides.back) }, sheet.number);
          }
        }
      }
    }
  }

  /** A step's details taken from its sheet after a change, when they differ */
  private async followSheet(ctx: Ctx, id: string, before: StepDetails, after: StepDetails, sheetNumber: string) {
    const changes = diff({ details: before }, { details: after }, ['details']);
    if (!changes.length) return;
    await this.locked(ctx, id);
    await ctx.tx.update(processSteps).set({ details: after, updatedAt: new Date() }).where(eq(processSteps.id, id));
    await this.audit.record(ctx, { docType: PS, docId: id, action: 'update', changes, reason: `${sheetNumber} changed` });
  }

  /** A step cancelled by its sheet's change (locked first) */
  private async cancelStep(ctx: Ctx, id: string, reason: string) {
    await this.locked(ctx, id);
    await this.cancelLocked(ctx, id, reason);
  }

  /**
   * A foils or emboss step the team set to repeat, not sent yet: the block it would reuse (when one is registered) or
   * why there is none, to choose it (reuse). Reads only; null for any other step
   */
  private async toolToReuse(ctx: Ctx, row: Awaited<ReturnType<ProcessStepsService['state']>>['row'], status: string, rows: SheetRow[]) {
    const toolKind = STEP_KINDS[row.kind].tool;
    if (!toolKind || !DRAFT_KINDS.includes(row.kind) || !NOT_SENT_YET.includes(status) || !isRepeat(row.details) || !rows.length) return null;
    const candidates = await this.tools.activeFor(ctx, toolKind, { productIds: rows.map((r) => r.productId), artworkNumbers: rows.map((r) => r.designNumber ?? '') });
    const { tool, why } = toolForRepeat(toolKind, candidates, rows, rows.reduce((t, r) => t + r.ups, 0));
    return { tool: tool ? { id: tool.id, code: tool.code, ups: tool.ups } : null, why };
  }

  /** Several steps as get() gives each, for a list page: a Job Sheet that many of them share is read once */
  async getMany(ctx: Ctx, ids: string[]) {
    const read = this.sheetsRead(ctx);
    return Promise.all(ids.map((id) => this.get(ctx, id, read)));
  }

  /** Job Sheets and their rows, each read once for one answer (only for reading: nothing is written between) */
  private sheetsRead(ctx: Ctx) {
    const once = <T>() => { const seen = new Map<string, Promise<T>>(); return (key: string, make: () => Promise<T>) => { if (!seen.has(key)) seen.set(key, make()); return seen.get(key) as Promise<T>; }; };
    const sheets = once<Sheet>();
    const rows = once<SheetRow[]>();
    return {
      sheet: (id: string) => sheets(id, () => this.sheets.get(ctx, id)),
      rows: (sheet: Sheet, artworkId: string | null) => rows(`${sheet.id}|${artworkId ?? ''}`, () => this.rowsOf(ctx, sheet, artworkId)),
    };
  }

  /** The step with its sheet and rows now, its vendor, machine, tool, every round with its links, responses and the designer's decision, and its flow. Reads only */
  async get(ctx: Ctx, id: string, read: SheetsRead = this.sheetsRead(ctx)) {
    const { row, doc, rounds } = await this.state(ctx, id);
    const sheet = await read.sheet(row.sheetId);
    const rows = this.forStep(row.kind, row.artworkId, await read.rows(sheet, row.artworkId));
    const tokens = await ctx.tx.select().from(processStepTokens).where(eq(processStepTokens.stepId, id)).orderBy(asc(processStepTokens.createdAt));
    const responses = await ctx.tx.select().from(processStepResponses).where(eq(processStepResponses.stepId, id)).orderBy(asc(processStepResponses.receivedAt));
    // A round's decision is its latest (a decision changed later is a new one)
    const reviews = await ctx.tx.select().from(processStepReviews).where(eq(processStepReviews.stepId, id)).orderBy(desc(processStepReviews.decidedAt));
    const supplier = row.supplierId ? await this.suppliers.get(ctx, row.supplierId) : null;
    const machine = row.machineId ? await this.machines.get(ctx, row.machineId) : null;
    const tool = row.toolId ? await this.tools.get(ctx, row.toolId) : null;
    const artwork = row.artworkId ? rows[0] ?? null : null;
    const { tenantId: _t, ...rest } = row;
    const coatingName = row.coatingId ? (await this.options.getMany(ctx, [row.coatingId]))[0]?.name ?? null : null;
    return {
      coatingName, entry: await this.entryOf(ctx, row, read), history: await this.movedHistory(ctx, id),
      ...rest, number: doc.label, status: doc.status, plateStatus: plateStatusOf(doc.status), kindLabel: STEP_KINDS[row.kind].label,
      sheet: { id: sheet.id, number: sheet.number, status: sheet.status, machineName: sheet.machineName, jobSize: sheet.jobSize, paperName: sheet.paperName, sheetQuantity: sheet.sheetQuantity },
      artwork: row.artworkId ? { id: row.artworkId, number: artwork?.artworkNumber ?? (await this.docs.get(ctx, row.artworkId)).label, onSheet: !!artwork } : null,
      rows: rows.map((r) => ({
        artworkId: r.artworkId, artworkNumber: r.artworkNumber, sobNumber: r.sobNumber, orderNumber: r.orderNumber, productName: r.productName, clientName: r.clientName,
        designNumber: r.designNumber, repeat: r.repeat, ups: r.ups,
        // Its SOB's process: each side's colours and Pantone inks (the Printing Plate form shows them per artwork)
        front: r.front, back: r.back, dieCut: r.dieCut, emboss: r.emboss,
      })),
      // The sheet's colours now (a printing plate's); what went out is in each round
      sides: row.kind === 'printing_plate' ? sidesOf(rows) : null,
      supplier: supplier ? { id: supplier.id, code: supplier.code, name: supplier.name, email: supplier.email ?? supplier.contactEmail } : null,
      machine: machine ? { id: machine.id, code: machine.code, name: machine.name, plateType: machine.plateType, plateLengthMm: machine.plateLengthMm, plateWidthMm: machine.plateWidthMm, gripperMm: machine.gripperMm } : null,
      tool: tool ? { id: tool.id, kind: tool.kind, code: tool.code, name: tool.name, ups: tool.ups, status: tool.status } : null,
      toolToReuse: await this.toolToReuse(ctx, row, doc.status, rows),
      rounds: rounds.map((r) => {
        const review = reviews.find((v) => v.roundId === r.id);
        const { tenantId: _rt, stepId: _rs, ...round } = r;
        return {
          ...round, latest: r.roundNo === row.currentRound,
          links: tokens.filter((k) => k.roundId === r.id).map((k) => ({ id: k.id, kind: k.kind, email: k.email, expiresAt: k.expiresAt, openedAt: k.openedAt, revokedAt: k.revokedAt, revokedReason: k.revokedReason })),
          responses: responses.filter((p) => p.roundId === r.id).map((p) => ({ id: p.id, email: p.email, answer: p.answer, message: p.message, attachmentUrl: p.attachmentUrl, receivedAt: p.receivedAt })),
          review: review ? { decision: review.decision, comments: review.comments, fileUrl: review.fileUrl, decidedBy: review.decidedBy, decidedAt: review.decidedAt } : null,
        };
      }),
      flow: await this.docs.flow(ctx, id),
      // The one flow (owner 2026-12-26): Details > Sent > Received > QC > Ready; its QC and our stock at its vendor
      stage: stageOf(doc.status, row.qcState),
      qc: {
        state: row.qcState, piece: VENDOR_STOCK[row.kind].piece, pieces: doc.status === 'done' && row.qcState === 'waiting' ? await this.qcPieces(ctx, row) : null,
        checks: (await ctx.tx.select({ id: processStepQc.id, roundNo: processStepQc.roundNo, pieces: processStepQc.pieces, passed: processStepQc.passed, rejected: processStepQc.rejected, fault: processStepQc.fault, note: processStepQc.note, decidedAt: processStepQc.decidedAt, byName: users.name, cancelledAt: processStepQc.cancelledAt, cancelReason: processStepQc.cancelReason })
          .from(processStepQc).leftJoin(users, eq(users.id, processStepQc.decidedBy)).where(eq(processStepQc.stepId, id)).orderBy(asc(processStepQc.decidedAt)))
          .map((c) => ({ ...c, faultWord: c.fault ? QC_FAULTS[c.fault as keyof typeof QC_FAULTS] : null })),
      },
      vendorStock: await this.stock.ofStep(ctx, { id, kind: row.kind, supplierId: row.supplierId }),
    };
  }

  /**
   * The foils / emboss entry a step is in: its first step, and every step of it (the first first) with its sheet, ArtWork,
   * SOB, product, UPS, reference and kinds (the old team's selectedEmbossIds / selectedFoilIds). Null: on its own
   */
  private async entryOf(ctx: Ctx, row: { id: string; groupId: string | null }, read: SheetsRead) {
    if (!row.groupId) return null;
    const ids = (await ctx.tx.select({ id: processSteps.id }).from(processSteps).innerJoin(documents, eq(documents.id, processSteps.id))
      .where(eq(processSteps.groupId, row.groupId)).orderBy(sql`${processSteps.id} <> ${row.groupId}`, asc(documents.number))).map((r) => r.id);
    const steps = [];
    for (const sid of ids) {
      const st = await this.state(ctx, sid);
      const sheet = await read.sheet(st.row.sheetId);
      const r = this.forStep(st.row.kind, st.row.artworkId, await read.rows(sheet, st.row.artworkId))[0] ?? null;
      const d = st.row.details;
      steps.push({
        id: sid, number: st.doc.label, status: st.doc.status, sheetId: sheet.id, sheetNumber: sheet.number, artworkId: st.row.artworkId, artworkNumber: r?.artworkNumber ?? null,
        sobId: r?.sobId ?? null, sobNumber: r?.sobNumber ?? null, productId: r?.productId ?? null, productName: r?.productName ?? null, ups: r?.ups ?? null,
        reference: d.kind === 'foils' || d.kind === 'emboss' ? d.reference ?? null : null, types: d.kind === 'emboss' ? d.types ?? [] : [],
      });
    }
    return { mainId: row.groupId, isMain: row.groupId === row.id, steps };
  }

  /**
   * What a step moved from the current app had before the platform (its plate logs and the vendors' emailed responses,
   * kept in its change log at the move), oldest first; none for a step made here
   */
  private async movedHistory(ctx: Ctx, id: string) {
    const rows = await ctx.tx.select({ at: changeLog.at, userId: changeLog.userId, changes: changeLog.changes, reason: changeLog.reason }).from(changeLog)
      .where(and(eq(changeLog.docId, id), sql`(${changeLog.changes} @> '[{"field": "currentAppLog"}]'::jsonb or ${changeLog.changes} @> '[{"field": "vendorResponse"}]'::jsonb)`)).orderBy(asc(changeLog.seq));
    return rows.flatMap((r) => ((r.changes ?? []) as { field: string; to: Record<string, string | null> }[]).filter((c) => c.field === 'currentAppLog' || c.field === 'vendorResponse').map((c) => (c.field === 'currentAppLog'
      ? { type: 'log' as const, at: r.at, userId: r.userId, action: c.to?.action ?? '', by: c.to?.by ?? null, role: c.to?.role ?? null, fileUrl: c.to?.fileUrl ?? null, comments: (r.reason ?? '').replace(/^Current app: [^(]*\(?/, '').replace(/\)$/, '') || null }
      : { type: 'response' as const, at: r.at, userId: null, action: 'Vendor Response Received', by: c.to?.from ?? null, role: 'Vendor', fileUrl: c.to?.fileUrl ?? null, comments: c.to?.comments ?? null })));
  }

  /** A sheet's steps (every one, cancelled too) and which kinds it needs, shown with the sheet */
  async ofSheet(ctx: Ctx, sheetId: string) {
    const sheet = await this.sheets.get(ctx, sheetId);
    const rows = await this.rowsOf(ctx, sheet);
    // Steps made together share their time: then by number
    const steps = await this.rowsList(ctx, eq(processSteps.sheetId, sheetId), [asc(documents.createdAt), asc(documents.number)]);
    return {
      sheetId: sheet.id, sheetNumber: sheet.number, sheetStatus: sheet.status,
      needs: (Object.keys(STEP_KINDS) as StepKind[]).map((kind) => ({
        kind, label: STEP_KINDS[kind].label, needed: rows.some((r) => needs(kind, r)),
        artworks: STEP_KINDS[kind].perArtwork ? rows.filter((r) => needs(kind, r)).map((r) => ({ artworkId: r.artworkId, artworkNumber: r.artworkNumber })) : undefined,
        open: steps.filter((s) => s.kind === kind && !CLOSED.includes(s.status)).map((s) => s.number),
      })),
      steps,
    };
  }

  private async rowsList(ctx: Ctx, where: SQL | undefined, order: SQL[], paging?: { limit: number; offset: number }) {
    const sheetNo = sql<string>`(select number from documents sd where sd.id = ${qualified(processSteps.sheetId)})`;
    const artworkNo = sql<string | null>`(select number from documents ad where ad.id = ${qualified(processSteps.artworkId)})`;
    const base = ctx.tx.select({
      id: processSteps.id, number: documents.number, status: documents.status, kind: processSteps.kind, sheetId: processSteps.sheetId, sheetNumber: sheetNo,
      artworkId: processSteps.artworkId, artworkNumber: artworkNo, supplierName: suppliers.name, toolId: processSteps.toolId, toolCode: tools.code,
      currentRound: processSteps.currentRound, cancelReason: processSteps.cancelReason, createdAt: processSteps.createdAt, updatedAt: processSteps.updatedAt, qcState: processSteps.qcState,
      // The list (a page, or every row for its export) shows what the process approval reports showed, and the step's
      // own vendor, machine, designer, details and last file (the current screens' list columns read them)
      ...(paging ? {
        ...reportFields(), supplierId: processSteps.supplierId, machineId: processSteps.machineId, designerId: processSteps.designerId, details: processSteps.details,
        groupId: processSteps.groupId, coatingId: processSteps.coatingId, coatingName: sql<string | null>`(select o.name from process_options o where o.id = ${qualified(processSteps.coatingId)})`,
        fileUrl: processSteps.fileUrl, machineName: sql<string | null>`(select m.name from machines m where m.id = ${qualified(processSteps.machineId)})`,
      } : {}),
    }).from(processSteps).innerJoin(documents, eq(documents.id, processSteps.id)).leftJoin(suppliers, eq(suppliers.id, processSteps.supplierId))
      .leftJoin(tools, eq(tools.id, processSteps.toolId)).where(where).orderBy(...order);
    const rows = paging ? await base.limit(paging.limit).offset(paging.offset) : await base;
    return rows.map((r) => ({
      ...r, number: r.number as string, kind: r.kind as StepKind, kindLabel: STEP_KINDS[r.kind as StepKind].label, plateStatus: plateStatusOf(r.status),
      // A step saved before the modes and the die drawing's type existed: new, auto (as its page reads it)
      ...('details' in r && r.details ? { details: normalDetails(r.details as StepDetails) } : {}),
    }));
  }

  /** The steps of the kinds the user may read: by kind, status, sheet, or a number / vendor / sheet number searched */
  /**
   * The steps of the kinds the user may read: by kind, status (the reports' complete is done, deleted cancelled), sheet,
   * vendor, ArtWork, order or plant, the days they were made on (a die drawing's report: the days it was first sent),
   * or a number / vendor / sheet number searched (the current app's five process approval reports)
   */
  async list(ctx: Ctx, query: ProcessStepListQuery & { kinds: StepKind[]; scopes?: Partial<Record<StepKind, DataScope>> }, paging: Paging = parsePaging(query)) {
    const where = and(this.listWhere(query), this.statusWhere(query));
    // A column header's sort (the old team's report and list headers), the newest first after it
    const sheetNo = sql`(select number from documents sd where sd.id = ${qualified(processSteps.sheetId)})`;
    const order = sortOf(query.sort, {
      number: documents.number, status: documents.status, createdAt: documents.createdAt, date: documents.createdAt,
      jobCardNo: sheetNo, 'jobCardNo.jobCardNo': sheetNo, supplier: suppliers.name, vendor: suppliers.name,
    }, [desc(documents.createdAt), desc(documents.number)]);
    const rows = await this.rowsList(ctx, where, order, paging);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(processSteps).innerJoin(documents, eq(documents.id, processSteps.id))
      .leftJoin(suppliers, eq(suppliers.id, processSteps.supplierId)).where(where);
    return paged(rows, total, paging);
  }

  /** The statuses asked; an entry's other steps in their own (memberStatuses), when asked */
  private statusWhere(query: ProcessStepListQuery) {
    const asked = oneOf(documents.status, statusesOf(query.status, STEP_STATUS_ALIASES));
    if (query.memberStatuses === undefined) return asked;
    return or(and(sql`not ${isMember()}`, asked), query.memberStatuses.length ? and(isMember(), inArray(documents.status, query.memberStatuses)) : sql`false`);
  }

  /** The list's counts per status (GET /admin/process-steps/counts): the same kinds and query but its status */
  async counts(ctx: Ctx, query: ProcessStepListQuery & { kinds: StepKind[]; scopes?: Partial<Record<StepKind, DataScope>> }): Promise<TabCounts> {
    const rows = await ctx.tx.select({ status: documents.status, n: sql<number>`count(*)::int` }).from(processSteps).innerJoin(documents, eq(documents.id, processSteps.id))
      .leftJoin(suppliers, eq(suppliers.id, processSteps.supplierId)).where(and(this.listWhere(query), query.memberStatuses?.length === 0 ? sql`not ${isMember()}` : undefined)).groupBy(documents.status);
    return statusCountsOf(rows, STEP_TABS);
  }

  /** The list's conditions but its status: the kinds asked, each within its plants */
  private listWhere(query: ProcessStepListQuery & { kinds: StepKind[]; scopes?: Partial<Record<StepKind, DataScope>> }) {
    const q = typeof query.q === 'string' ? query.q.trim() : '';
    const sheetNo = sql`(select number from documents sd where sd.id = ${qualified(processSteps.sheetId)})`;
    const range = dateRangeOf(query);
    const sentRange = dateRangeOf({ fromDate: query.sentFrom, toDate: query.sentTo });
    // The day it was first sent, or made when it is not sent yet (the die drawing report's Sending Date, on screen and in Excel)
    const firstSent = sql`coalesce((select min(r.sent_at) from process_step_rounds r where r.step_id = ${qualified(processSteps.id)}), ${qualified(processSteps.createdAt)})`;
    return and(
      inArray(processSteps.kind, query.kinds.length ? query.kinds : ['-']),
      // Each kind within the companies and plants where its read right is held
      query.scopes ? or(...query.kinds.map((k) => and(eq(processSteps.kind, k), inScope(query.scopes?.[k] ?? { companyIds: [], plantIds: [] }, processSteps.companyId, processSteps.plantId)))) : undefined,
      oneOf(processSteps.sheetId, idsOf(query.jobSheetId, 'Job Sheet')),
      oneOf(processSteps.supplierId, idsOf(query.supplierId, 'supplier')),
      oneOf(processSteps.artworkId, idsOf(query.artworkId, 'ArtWork')),
      oneOf(processSteps.orderId, idsOf(query.orderId, 'order')),
      oneOf(processSteps.plantId, idsOf(query.plantId, 'plant')),
      onLocalDays(processSteps.createdAt, processSteps.companyId, range),
      sentRange.from || sentRange.to ? onLocalDays(firstSent, processSteps.companyId, sentRange) : undefined,
      q ? or(ilike(documents.number, likeText(q)), sql`${sheetNo} ilike ${likeText(q)}`, ilike(suppliers.name, likeText(q)),
        // As the old team's lists searched: its status, its ArtWork / SOB / order numbers and design's Art Work number, its
        // designer, and its own details (plate coatings, colours, foils …)
        ilike(documents.status, likeText(q)),
        sql`exists (select 1 from documents xd where xd.id in (${qualified(processSteps.artworkId)}, ${qualified(processSteps.sobId)}, ${qualified(processSteps.orderId)}) and xd.number ilike ${likeText(q)})`,
        sql`exists (select 1 from job_sheet_rows r join documents ad on ad.id in (r.artwork_id, r.sob_id) where r.sheet_id = ${qualified(processSteps.sheetId)} and ad.number ilike ${likeText(q)})`,
        // Two conditions, not one with an "or": each then uses its index (one read every sheet's rows again for each step)
        sql`exists (select 1 from job_sheet_rows r join orders_received o on o.id = r.order_id where r.sheet_id = ${qualified(processSteps.sheetId)} and o.artwork_number ilike ${likeText(q)})`,
        sql`exists (select 1 from orders_received o where o.id = ${qualified(processSteps.orderId)} and o.artwork_number ilike ${likeText(q)} and exists (select 1 from job_sheet_rows r where r.order_id = o.id))`,
        sql`exists (select 1 from users u where u.id = ${qualified(processSteps.designerId)} and u.name ilike ${likeText(q)})`,
        sql`${qualified(processSteps.details)}::text ilike ${likeText(q)}`) : undefined,
    );
  }
}
