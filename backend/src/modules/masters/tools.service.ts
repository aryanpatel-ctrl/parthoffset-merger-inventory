import { Injectable } from '@nestjs/common';
import { likeText } from '../../common/like';
import { and, asc, desc, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { paged, parsePaging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { clients, documents, products, suppliers, toolMoves, tools, users } from '../../db/schema';
import { TOOL_MOVES, ToolMove, checkMove, conditionLabel, lifeOf, lifeOver, maxUsesOf, moveOf, usesOf } from './domain/tool-cycle';
import { handCode } from './domain/fields';
import { OPERATION_TOOLS } from '../manufacturing/domain/schedule-rules';
import { idOf, masterName, optionalText, statusOf, textOf } from '../../common/fields';
import { TOOL_KINDS, ToolKind, toolKindOf, upsOf } from './domain/production-masters';
import { SettingsService } from '../../core/settings/settings.service';
import { ADD_TYPED_VALUES } from './domain/item-attributes';
import { reasonLinkOf } from './reason-views';
import { SuppliersService } from './suppliers.service';

const blank = (v: unknown) => v === undefined || v === null || v === '';

export interface ToolInput {
  kind?: string;
  code?: string;
  name?: string;
  clientId?: string | null;
  productId?: string | null;
  artworkNumber?: string | null;
  supplierId?: string | null;
  ups?: number | null;
  /** An offset die's type (Master › Reasons › Die type, 0215): the id, or the words as typed (one the list lacks is added: setting masters.add_typed_values) */
  dieType?: string | null;
  dieTypeId?: string | null;
  reference?: string | null;
  remark?: string | null;
  /** A die's drawing revision, a plate set's version */
  revision?: string | null;
  /** Where it is kept in the tooling store */
  location?: string | null;
  /** Its life: the uses it gives before it is refurbished; none: no limit */
  maxUses?: number | string | null;
  reason?: string;
}

/** A move of the tool cycle: to which operation and document it is issued (or to a vendor), the uses a return adds, why */
export interface ToolMoveInput {
  issuedTo?: string | null;
  docId?: string | null;
  supplierId?: string | null;
  uses?: unknown;
  note?: string | null;
}

/** Tools are Ready once received and once back from a job (owner 2026-12-25: received means ready); on, both go To Inspect first (the PDF's cycle) */
export const TOOL_RECEIVED_INSPECTION = 'tools.received_inspection';

const FIELDS = ['name', 'clientId', 'productId', 'artworkNumber', 'supplierId', 'ups', 'dieType', 'dieTypeId', 'reference', 'remark', 'revision', 'location', 'maxUses'] as const;
/** An offset die's type as Master › Reasons names it now */
const dieTypeSql = sql<string | null>`(select r.label from reasons r where r.id = ${qualified(tools.dieTypeId)})`;

/**
 * Reusable tools (SAP: production resources / tools): offset dies, emboss blocks and foils blocks, the current app's
 * three masters in one, each kind under its own rights. A tool is for a product and / or a design number (so a
 * repeat order finds it), its client the product's; made by a supplier with the tooling role; its UPS, die type (an
 * offset die's), reference and remark. One code per kind. A process step may register the tool it made (see the
 * process steps), and a later step reuses it.
 */
@Injectable()
export class ToolsService {
  constructor(
    private readonly audit: AuditService,
    private readonly suppliers: SuppliersService,
    private readonly settings: SettingsService,
  ) {}

  private async values(ctx: Ctx, kind: ToolKind, input: ToolInput, before?: Awaited<ReturnType<ToolsService['get']>>) {
    const label = TOOL_KINDS[kind].label;
    const pick = <K extends keyof ToolInput>(k: K, fallback: unknown) => (input[k] === undefined ? fallback : input[k]);
    const name = masterName(pick('name', before?.name), `An ${label.toLowerCase()}`.replace(/^An ([^aeiou])/i, 'A $1'));
    const productIdRaw = pick('productId', before?.productId ?? null);
    const productId = productIdRaw === null || productIdRaw === '' ? null : idOf(productIdRaw, 'product');
    const artworkNumber = optionalText(pick('artworkNumber', before?.artworkNumber ?? null), 'The design number', 50);
    if (!productId && !artworkNumber) throw new DomainError(`Say what the ${label.toLowerCase()} is for: its product and / or the design number`, 422);
    const clientIdRaw = pick('clientId', before?.clientId ?? null);
    let clientId = clientIdRaw === null || clientIdRaw === '' ? null : idOf(clientIdRaw, 'client');
    if (productId && productId !== before?.productId) {
      const [p] = await ctx.tx.select({ name: products.name, clientId: products.clientId, status: products.status }).from(products).where(eq(products.id, productId)).limit(1);
      if (!p) throw new DomainError('Product not found', 404);
      if (p.status !== 1) throw new DomainError(`${p.name} is inactive`, 422);
      if (clientId && clientId !== p.clientId) throw new DomainError(`${p.name} is another client's product`, 422);
      clientId = p.clientId;
    } else if (productId && clientId !== before?.clientId) {
      // The product stays: its client stays the tool's (another client is refused, none keeps the product's)
      const [p] = await ctx.tx.select({ name: products.name, clientId: products.clientId }).from(products).where(eq(products.id, productId)).limit(1);
      if (!p) throw new DomainError('Product not found', 404);
      if (clientId && clientId !== p.clientId) throw new DomainError(`${p.name} is another client's product`, 422);
      clientId = p.clientId;
    } else if (clientId && clientId !== before?.clientId) {
      const [c] = await ctx.tx.select({ id: clients.id, status: clients.status, name: clients.name }).from(clients).where(eq(clients.id, clientId)).limit(1);
      if (!c) throw new DomainError('Client not found', 404);
      if (c.status !== 1) throw new DomainError(`${c.name} is inactive`, 422);
    }
    const supplierRaw = pick('supplierId', before?.supplierId ?? null);
    const supplierId = supplierRaw === null || supplierRaw === '' ? null : idOf(supplierRaw, 'vendor');
    if (supplierId && supplierId !== before?.supplierId) await this.suppliers.vendor(ctx, supplierId);
    if (kind !== 'offset_die' && (textOf(input.dieType) || textOf(input.dieTypeId))) throw new DomainError('Only an offset die has a die type', 422);
    const die = await reasonLinkOf(ctx, 'die_type', { id: input.dieTypeId, text: input.dieType === undefined ? undefined : optionalText(input.dieType, 'Die type', 100) ?? '' }, before?.dieTypeId ?? null,
      { add: (await this.settings.get<boolean>(ctx, ADD_TYPED_VALUES)).value, audit: this.audit, at: `an ${label.toLowerCase()}` });
    const dieTypeId = die === undefined ? before?.dieTypeId ?? null : die?.id ?? null;
    if (dieTypeId && kind !== 'offset_die') throw new DomainError('Only an offset die has a die type', 422);
    return {
      name, clientId, productId, artworkNumber, supplierId, ups: upsOf(pick('ups', before?.ups ?? null)), dieTypeId, dieType: die === undefined ? before?.dieType ?? null : die?.label ?? null,
      reference: optionalText(pick('reference', before?.reference ?? null), 'Reference', 100), remark: optionalText(pick('remark', before?.remark ?? null), 'Remark', 500),
      revision: optionalText(pick('revision', before?.revision ?? null), 'The revision', 30), location: optionalText(pick('location', before?.location ?? null), 'The location', 100),
      maxUses: maxUsesOf(pick('maxUses', before?.maxUses ?? null)),
    };
  }

  private async assertCodeFree(ctx: Ctx, kind: ToolKind, code: string, exceptId?: string) {
    const [other] = await ctx.tx.select({ code: tools.code }).from(tools)
      .where(and(eq(tools.kind, kind), sql`lower(${tools.code}) = lower(${code})`, exceptId ? ne(tools.id, exceptId) : undefined)).limit(1);
    if (other) throw new DomainError(`${TOOL_KINDS[kind].label} ${other.code} already exists`, 409);
  }

  /** A tool entered by hand, or registered from the process step it was made in (`sourceStepId`) */
  async create(ctx: Ctx, input: ToolInput, sourceStepId: string | null = null) {
    const kind = toolKindOf(input.kind);
    if (!textOf(input.code)) throw new DomainError(`Give the ${TOOL_KINDS[kind].label.toLowerCase()}'s code`, 422);
    const code = handCode(textOf(input.code), TOOL_KINDS[kind].label);
    await this.assertCodeFree(ctx, kind, code);
    const v = await this.values(ctx, kind, input);
    const { dieType: _d, ...cols } = v;
    const condition = (await this.settings.get<boolean>(ctx, TOOL_RECEIVED_INSPECTION)).value ? 'inspect' : 'ready';
    const [row] = await ctx.tx.insert(tools).values({ tenantId: ctx.tenantId, kind, code, ...cols, condition, sourceStepId, createdBy: ctx.userId }).returning({ id: tools.id });
    await this.moved(ctx, row.id, { action: 'registered', fromCondition: null, toCondition: condition, docId: sourceStepId });
    await this.audit.record(ctx, {
      docType: 'TOOL', docId: row.id, action: 'create',
      changes: [{ field: 'kind', from: null, to: kind }, { field: 'code', from: null, to: code }, { field: 'name', from: null, to: v.name }, ...(sourceStepId ? [{ field: 'sourceStepId', from: null, to: sourceStepId }] : [])],
    });
    return this.get(ctx, row.id);
  }

  async update(ctx: Ctx, id: string, input: ToolInput) {
    const before = await this.get(ctx, id);
    if (input.kind !== undefined && toolKindOf(input.kind) !== before.kind) throw new DomainError('A tool\'s kind can\'t change: make a new one', 422);
    if (input.code !== undefined && textOf(input.code).toUpperCase() !== before.code.toUpperCase()) throw new DomainError('A tool\'s code can\'t change', 422);
    const v = await this.values(ctx, before.kind, input, before);
    const changes = diff(before, { ...before, ...v }, [...FIELDS]);
    if (!changes.length) return before;
    const { dieType: _d, ...cols } = v;
    await ctx.tx.update(tools).set({ ...cols, updatedAt: new Date() }).where(eq(tools.id, id));
    await this.audit.record(ctx, { docType: 'TOOL', docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    // A life set below what it has given already: it waits to be refurbished from now (in the store; an issued one on its return)
    if (changes.some((c) => c.field === 'maxUses')) await this.lifeChecked(ctx, id);
    return this.get(ctx, id);
  }

  /**
   * Active (1) or inactive (0: retired, an obsolete revision, worn out or lost; never reused again). Retired from the
   * store only (an issued tool is returned first); brought back, it is inspected before it is used
   */
  async setStatus(ctx: Ctx, id: string, status: unknown, reason?: string) {
    const to = statusOf(status);
    const before = await this.locked(ctx, id);
    if (before.status === to) return this.get(ctx, id);
    const note = optionalText(reason, 'Reason');
    const move: ToolMove = to === 0 ? 'retire' : 'reinstate';
    if (to === 0 && before.condition === 'issued') throw new DomainError(`${before.code} is issued: it is returned before it is retired`, 409);
    const condition = to === 0 ? 'retired' : TOOL_MOVES.reinstate.to;
    await ctx.tx.update(tools).set({ status: to, condition, updatedAt: new Date() }).where(eq(tools.id, id));
    await this.moved(ctx, id, { action: move, fromCondition: before.condition, toCondition: condition, note });
    await this.audit.record(ctx, { docType: 'TOOL', docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }, { field: 'condition', from: before.condition, to: condition }], reason: note });
    return this.get(ctx, id);
  }

  /** A tool in the store whose life is used up waits to be refurbished (its move recorded); said back so the caller knows */
  private async lifeChecked(ctx: Ctx, id: string) {
    const t = await this.locked(ctx, id);
    if (!['ready', 'inspect'].includes(t.condition) || !lifeOver(t)) return false;
    await ctx.tx.update(tools).set({ condition: 'refurbish', updatedAt: new Date() }).where(eq(tools.id, id));
    const l = lifeOf(t);
    await this.moved(ctx, id, { action: 'life_over', fromCondition: t.condition, toCondition: 'refurbish', note: `${l.used} of ${l.limit} uses` });
    await this.audit.record(ctx, { docType: 'TOOL', docId: id, action: 'update', changes: [{ field: 'condition', from: t.condition, to: 'refurbish' }], reason: `Its life is used up: ${l.used} of ${l.limit} uses` });
    return true;
  }

  private async locked(ctx: Ctx, id: string) {
    const [t] = await ctx.tx.select({ id: tools.id, code: tools.code, kind: tools.kind, status: tools.status, condition: tools.condition, usageCount: tools.usageCount, issuedDocId: tools.issuedDocId, outOrderId: tools.outOrderId, maxUses: tools.maxUses, lifeFrom: tools.lifeFrom, lifeExtra: tools.lifeExtra })
      .from(tools).where(eq(tools.id, id)).for('update').limit(1);
    if (!t) throw new DomainError('Tool not found', 404);
    return t;
  }

  private async moved(ctx: Ctx, toolId: string, m: { action: ToolMove | 'registered' | 'life_over'; fromCondition: string | null; toCondition: string; issuedTo?: string | null; docId?: string | null; supplierId?: string | null; uses?: number | null; note?: string | null }) {
    // Its own moment (clock_timestamp, not the transaction's now()): two moves of one save keep their order (return, then damaged)
    await ctx.tx.insert(toolMoves).values({ tenantId: ctx.tenantId, toolId, ...m, by: ctx.userId, at: sql`clock_timestamp()` });
  }

  /**
   * The sheets a tool out at a work order ran there, when its return does not say its uses (owner 2027-01-01: from what
   * ran, not typed): the input of that job's operations using its kind. None: nothing ran, or it was out at a vendor
   */
  private async ranOn(ctx: Ctx, t: { kind: string; issuedDocId: string | null }): Promise<number | undefined> {
    const ops = Object.entries(OPERATION_TOOLS).filter(([, kinds]) => kinds.includes(t.kind)).map(([op]) => op);
    if (!t.issuedDocId || !ops.length) return undefined;
    const [r] = (await ctx.tx.execute<{ q: string | null }>(sql`select sum(x.input_qty) as q from work_order_outputs x join work_order_operations o on o.wo_id = x.wo_id and o.seq = x.seq
      where x.wo_id = ${t.issuedDocId} and x.cancelled_at is null and o.operation in ${ops}`)).rows;
    return Number(r?.q ?? 0) > 0 ? Math.max(1, Math.round(Number(r.q))) : undefined;
  }

  /**
   * A move of the tool cycle (the PDF: Inspect > Ready > Issued > Returned > Inspect): issued to an operation (words
   * and / or its document) or to a vendor (it stays visible as at that vendor until it is returned); returned with its
   * uses (usage count); inspected OK (Ready) or damaged (blocked); repaired (to be inspected again). Retire and bring
   * back are the tool's status (setStatus)
   */
  async move(ctx: Ctx, id: string, action: unknown, input: ToolMoveInput = {}) {
    const move = moveOf(action);
    if (move === 'retire' || move === 'reinstate') return this.setStatus(ctx, id, move === 'retire' ? 0 : 1, input.note ?? undefined);
    const t = await this.locked(ctx, id);
    const note = optionalText(input.note, 'The note', 500);
    const inspect = move === 'return' ? !!(await this.settings.get<boolean>(ctx, TOOL_RECEIVED_INSPECTION)).value : true;
    const to = checkMove(t.code, t.condition, move, note, inspect);
    const changes: { field: string; from: unknown; to: unknown }[] = [{ field: 'condition', from: t.condition, to }];
    let set: Partial<typeof tools.$inferInsert> = { condition: to, updatedAt: new Date() };
    let issuedTo: string | null = null; let docId: string | null = null; let supplierId: string | null = null; let uses: number | null = null;
    if (move === 'issue') {
      issuedTo = optionalText(input.issuedTo, 'Issued to', 200);
      docId = input.docId ? idOf(input.docId, 'document') : null;
      supplierId = input.supplierId ? idOf(input.supplierId, 'vendor') : null;
      if (!issuedTo && !docId && !supplierId) throw new DomainError(`Say what ${t.code} is issued to: the operation, its job or the vendor`, 422);
      let docLabel: string | null = null;
      if (docId) {
        const [d] = await ctx.tx.select({ number: documents.number }).from(documents).where(eq(documents.id, docId)).limit(1);
        if (!d) throw new DomainError('Document not found', 404);
        docLabel = d.number;
      }
      const vendor = supplierId ? await this.suppliers.vendor(ctx, supplierId) : null;
      issuedTo = issuedTo ?? [docLabel, vendor?.name].filter(Boolean).join(', ');
      const now = new Date();
      set = { ...set, issuedTo, issuedDocId: docId, issuedAt: now, ...(vendor ? { outSupplierId: vendor.id, outSince: now } : {}) };
      changes.push({ field: 'issuedTo', from: null, to: issuedTo });
    } else if (move === 'return') {
      uses = usesOf(blank(input.uses) ? await this.ranOn(ctx, t) : input.uses);
      set = { ...set, issuedTo: null, issuedDocId: null, issuedAt: null, usageCount: t.usageCount + uses, ...(t.outOrderId ? {} : { outSupplierId: null, outSince: null }) };
      changes.push({ field: 'usageCount', from: t.usageCount, to: t.usageCount + uses });
    } else if (move === 'refurbished') {
      // A new life from here: what it has given so far is kept as its total
      set = { ...set, lifeFrom: t.usageCount, lifeExtra: 0 };
      changes.push({ field: 'lifeFrom', from: t.lifeFrom, to: t.usageCount });
    } else if (move === 'allow_use') {
      // So many uses more than it has given in this life (authorised, said why)
      uses = usesOf(input.uses === undefined || input.uses === null || input.uses === '' ? undefined : input.uses);
      if (input.uses === undefined || input.uses === null || input.uses === '') throw new DomainError(`Say how many uses more ${t.code} is allowed`, 422);
      const lifeExtra = Math.max(0, t.usageCount - t.lifeFrom - (t.maxUses ?? 0)) + uses;
      set = { ...set, lifeExtra };
      changes.push({ field: 'lifeExtra', from: t.lifeExtra, to: lifeExtra });
    }
    await ctx.tx.update(tools).set(set).where(eq(tools.id, id));
    await this.moved(ctx, id, { action: move, fromCondition: t.condition, toCondition: to, issuedTo, docId, supplierId, uses, note });
    await this.audit.record(ctx, { docType: 'TOOL', docId: id, action: 'update', changes, reason: note ?? `${TOOL_MOVES[move].label}: ${conditionLabel(to)}` });
    // Back with its life used up (the architecture flow's tool lifecycle test): Refurbish Required, the next job can't take it
    if (move === 'return') await this.lifeChecked(ctx, id);
    return this.get(ctx, id);
  }

  /** The tool's cycle so far, newest first: each move with who, when, to what and the uses */
  async moves(ctx: Ctx, id: string) {
    const rows = await ctx.tx.select({
      id: toolMoves.id, action: toolMoves.action, fromCondition: toolMoves.fromCondition, toCondition: toolMoves.toCondition, issuedTo: toolMoves.issuedTo,
      docId: toolMoves.docId, docNumber: documents.number, supplierId: toolMoves.supplierId, supplierName: suppliers.name, uses: toolMoves.uses, note: toolMoves.note,
      by: toolMoves.by, byName: users.name, at: toolMoves.at,
    }).from(toolMoves).leftJoin(documents, eq(documents.id, toolMoves.docId)).leftJoin(suppliers, eq(suppliers.id, toolMoves.supplierId)).leftJoin(users, eq(users.id, toolMoves.by))
      .where(eq(toolMoves.toolId, id)).orderBy(desc(toolMoves.at), desc(toolMoves.id));
    return rows.map((r) => ({ ...r, label: r.action === 'registered' ? 'Registered' : r.action === 'life_over' ? 'Life used up' : TOOL_MOVES[r.action as ToolMove].label, conditionLabel: conditionLabel(r.toCondition) }));
  }

  /**
   * Tools gone with a subcontracting order (owner 2026-12-04: the die, the block): at that job worker from now. One
   * already out with another order stays where it is. Manufacturing says which and when; the tool master is written here
   */
  async markOut(ctx: Ctx, toolIds: string[], at: { supplierId: string; orderId: string }) {
    if (!toolIds.length) return;
    await ctx.tx.update(tools).set({ outSupplierId: at.supplierId, outOrderId: at.orderId, outSince: new Date() })
      .where(and(inArray(tools.id, toolIds), sql`${tools.outOrderId} is null`));
  }

  /** Tools back in the plant: these, or (no ids) every tool out with this order */
  async markBack(ctx: Ctx, of: { orderId: string; toolIds?: string[] }) {
    if (of.toolIds && !of.toolIds.length) return;
    await ctx.tx.update(tools).set({ outSupplierId: null, outOrderId: null, outSince: null })
      .where(and(eq(tools.outOrderId, of.orderId), ...(of.toolIds ? [inArray(tools.id, of.toolIds)] : [])));
  }

  async get(ctx: Ctx, id: string) {
    const [found] = await ctx.tx.select({ t: tools, dieType: dieTypeSql }).from(tools).where(eq(tools.id, id)).limit(1);
    if (!found) throw new DomainError('Tool not found', 404);
    const row = { ...found.t, dieType: found.dieType };
    const names = await this.names(ctx, [row]);
    const { tenantId: _t, createdBy: _c, ...rest } = row;
    return { ...rest, kind: row.kind as ToolKind, kindLabel: TOOL_KINDS[row.kind as ToolKind].label, conditionLabel: conditionLabel(row.condition), life: lifeOf(row), ...names.get(row.id) };
  }

  /** The client, product and vendor names of these tools */
  private async names(ctx: Ctx, rows: { id: string; clientId: string | null; productId: string | null; supplierId: string | null }[]) {
    const ids = (k: 'clientId' | 'productId' | 'supplierId') => [...new Set(rows.map((r) => r[k]).filter((x): x is string => !!x))];
    const cs = ids('clientId').length ? await ctx.tx.select({ id: clients.id, name: clients.name }).from(clients).where(inArray(clients.id, ids('clientId'))) : [];
    const ps = ids('productId').length ? await ctx.tx.select({ id: products.id, name: products.name, code: products.code }).from(products).where(inArray(products.id, ids('productId'))) : [];
    const ss = ids('supplierId').length ? await ctx.tx.select({ id: suppliers.id, name: suppliers.name }).from(suppliers).where(inArray(suppliers.id, ids('supplierId'))) : [];
    return new Map(rows.map((r) => [r.id, {
      clientName: cs.find((c) => c.id === r.clientId)?.name ?? null, productName: ps.find((p) => p.id === r.productId)?.name ?? null,
      productCode: ps.find((p) => p.id === r.productId)?.code ?? null, supplierName: ss.find((s) => s.id === r.supplierId)?.name ?? null,
    }]));
  }

  /**
   * Active tools of a kind made for any of these products or design numbers, newest first (a repeat order's step
   * looks for the one it can reuse)
   */
  async activeFor(ctx: Ctx, kind: ToolKind, f: { productIds: string[]; artworkNumbers: string[] }) {
    return (await this.heldFor(ctx, f)).filter((t) => t.kind === kind).map(({ kind: _k, ...t }) => t);
  }

  /** Every active tool, of any kind, made for these products or design numbers, newest first (a Job Sheet's tools) */
  async heldFor(ctx: Ctx, f: { productIds: string[]; artworkNumbers: string[] }) {
    const numbers = [...new Set(f.artworkNumbers.map((n) => n.trim().toLowerCase()).filter(Boolean))];
    const productIds = [...new Set(f.productIds.filter(Boolean))];
    if (!productIds.length && !numbers.length) return [];
    const rows = await ctx.tx.select({ id: tools.id, kind: tools.kind, code: tools.code, name: tools.name, productId: tools.productId, artworkNumber: tools.artworkNumber, ups: tools.ups, condition: tools.condition, createdAt: tools.createdAt })
      .from(tools).where(and(eq(tools.status, 1), or(
        productIds.length ? inArray(tools.productId, productIds) : undefined,
        numbers.length ? inArray(sql`lower(${tools.artworkNumber})`, numbers) : undefined,
      ))).orderBy(desc(tools.createdAt), desc(tools.id));
    return rows.map((r) => ({ ...r, kind: r.kind as ToolKind }));
  }

  async list(ctx: Ctx, query: { kind?: string; kinds?: ToolKind[]; q?: string; clientId?: string; productId?: string; status?: string; page?: string; limit?: string }) {
    const paging = parsePaging(query);
    const q = textOf(query.q);
    const where = and(
      query.kind ? eq(tools.kind, toolKindOf(query.kind)) : query.kinds ? inArray(tools.kind, query.kinds.length ? query.kinds : ['-']) : undefined,
      query.status === 'all' ? undefined : eq(tools.status, query.status === '0' ? 0 : 1),
      query.clientId ? eq(tools.clientId, idOf(query.clientId, 'client')) : undefined,
      query.productId ? eq(tools.productId, idOf(query.productId, 'product')) : undefined,
      q ? or(ilike(tools.code, likeText(q)), ilike(tools.name, likeText(q)), ilike(tools.artworkNumber, likeText(q))) : undefined,
    );
    const rows = await ctx.tx.select({
      id: tools.id, kind: tools.kind, code: tools.code, name: tools.name, clientId: tools.clientId, productId: tools.productId, artworkNumber: tools.artworkNumber,
      supplierId: tools.supplierId, ups: tools.ups, dieType: dieTypeSql, dieTypeId: tools.dieTypeId, status: tools.status, sourceStepId: tools.sourceStepId,
      condition: tools.condition, usageCount: tools.usageCount, maxUses: tools.maxUses, lifeFrom: tools.lifeFrom, lifeExtra: tools.lifeExtra, revision: tools.revision, location: tools.location, issuedTo: tools.issuedTo, issuedAt: tools.issuedAt,
    }).from(tools).where(where).orderBy(asc(tools.kind), asc(tools.code)).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(tools).where(where);
    const names = await this.names(ctx, rows);
    return paged(rows.map((r) => ({ ...r, conditionLabel: conditionLabel(r.condition), life: lifeOf(r), ...names.get(r.id) })), total, paging);
  }
}
