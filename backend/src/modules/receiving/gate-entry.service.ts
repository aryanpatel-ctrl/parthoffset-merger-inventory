import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, ilike, inArray, or, sql, SQL } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { paged, Paging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { assertCan, Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import { MIN_REASON } from '../../core/documents/lifecycle';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { companies, documents, gateEntries, gateEntryLines, plants, poLines, suppliers } from '../../db/schema';
import { SettingsService } from '../../core/settings/settings.service';
import { localToday } from '../../common/local-dates';
import { financialYearStart } from '../../core/numbering/pattern';
import { inScope, DataScope } from '../../core/authz/data-scope';
import { WITH_SUPPLIER } from '../purchasing/domain/po-receipt-rules';
import { PoService } from '../purchasing/po.service';

export const GATE = 'GATE';
/**
 * ERPNext's Accounts Settings › Check Supplier Invoice Number Uniqueness (ERP deep dive 2026-12-22 §8.9): a supplier's
 * invoice number is on one delivery a financial year (the same delivery entered twice is refused). On by default
 */
export const SUPPLIER_INVOICE_UNIQUE = 'receiving.supplier_invoice_unique';
const READ = 'grn_read';
const WRITE = 'grn_create';
/** A challan quantity above this many times what is still open on the PO line is a typing mistake (the current app's) */
const CHALLAN_CAP_FACTOR = 10;

export interface GateLineInput { poLineId?: string | null; itemName?: string | null; uom?: string | null; challanQuantity?: number }
export interface GateEntryInput {
  plantId?: string | null;
  poId?: string | null;
  /** More POs of the same supplier and plant on the same lorry (report 2026-12-01 item 18): its lines may be on any */
  poIds?: string[] | null;
  supplierId?: string | null;
  supplierName?: string | null;
  gateInAt?: string | null;
  vehicleNo?: string | null;
  driverName?: string | null;
  driverPhone?: string | null;
  transporterName?: string | null;
  lrNo?: string | null;
  challanNo?: string | null;
  challanDate?: string | null;
  supplierInvoiceNo?: string | null;
  supplierInvoiceDate?: string | null;
  packages?: number | null;
  remarks?: string | null;
  lines?: GateLineInput[];
}
export interface GateListQuery { q?: string; status?: string; unordered?: string; poId?: string }

type Po = Awaited<ReturnType<PoService['get']>>;
const HEADER = ['vehicleNo', 'driverName', 'driverPhone', 'transporterName', 'lrNo', 'challanNo', 'challanDate', 'supplierInvoiceNo', 'supplierInvoiceDate', 'packages', 'remarks'] as const;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const text = (v: unknown, max: number, what: string): string | null => {
  if (v === undefined || v === null) return null;
  const t = String(v).trim();
  if (t.length > max) throw new DomainError(`${what} is at most ${max} characters`, 422);
  return t || null;
};
const day = (v: unknown, what: string): string | null => {
  if (v === undefined || v === null || v === '') return null;
  const t = String(v).slice(0, 10);
  if (!DATE.test(t) || Number.isNaN(Date.parse(`${t}T00:00:00Z`))) throw new DomainError(`${what} is a date like 2026-10-31`, 422);
  return t;
};

/**
 * Gate entries, as the current app (gateEntry.service.js; SAP: inbound delivery at the gate, Dynamics 365: arrival
 * journal): the lorry recorded before any stock moves. Its lines are PO lines (ordered) or items typed by name; a
 * delivery without a PO, or with a line not on its PO, is unordered: no GRN is made from it until it is linked to the
 * supplier's own PO (every line then on it), or it is sent back at the gate with the reason. A GRN made from an open,
 * ordered entry takes it (received; one GRN at a time, the entry locked); a GRN cancelled before its QC is posted gives
 * it back (open again). Rights as the current app: grn_read to see, grn_create to record and change (it was grn_update).
 */
@Injectable()
export class GateEntryService {
  constructor(
    private readonly docs: DocumentService,
    private readonly pos: PoService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
  ) {}

  /**
   * The supplier's invoice number once a financial year (by its invoice date, else the day it came in), on the gate
   * entries not cancelled, when Check supplier invoice number uniqueness is on
   */
  private async assertInvoiceOnce(ctx: Ctx, e: { id?: string; companyId: string; supplierId: string | null; invoiceNo: string | null | undefined; invoiceDate: string | null | undefined; gateInAt: Date }) {
    const no = e.invoiceNo?.trim();
    if (!e.supplierId || !no) return;
    if (!(await this.settings.get<boolean>(ctx, SUPPLIER_INVOICE_UNIQUE, { companyId: e.companyId })).value) return;
    const [company] = await ctx.tx.select({ timeZone: companies.timeZone, fyStartMonth: companies.fyStartMonth }).from(companies).where(eq(companies.id, e.companyId));
    const fyOf = (date: string | null, at: Date) => {
      const [year, month] = (date ?? localToday(company.timeZone, at)).split('-').map(Number);
      return financialYearStart({ year, month }, company.fyStartMonth);
    };
    const fy = fyOf(e.invoiceDate ?? null, e.gateInAt);
    const same = await ctx.tx.select({ id: gateEntries.id, number: documents.number, invoiceDate: gateEntries.supplierInvoiceDate, gateInAt: gateEntries.gateInAt })
      .from(gateEntries).innerJoin(documents, eq(documents.id, gateEntries.id))
      .where(and(eq(gateEntries.companyId, e.companyId), eq(gateEntries.supplierId, e.supplierId), sql`lower(${gateEntries.supplierInvoiceNo}) = lower(${no})`, sql`${documents.status} <> 'cancelled'`));
    const other = same.find((x) => x.id !== e.id && fyOf(x.invoiceDate, x.gateInAt) === fy);
    if (other) {
      throw new DomainError(`Supplier invoice ${no} is already on ${other.number ? `gate entry ${other.number}` : 'another gate entry'} of this supplier this financial year: the same delivery entered twice? (Settings › Check supplier invoice number uniqueness)`, 409);
    }
  }

  /** A PO goods may come in on (the GRN's own rule): sent or partly received, not on hold */
  private assertOpenForReceipt(po: Po) {
    if (po.status === 'cancelled') throw new DomainError(`${po.number} is cancelled: nothing can be received against it`, 409);
    // The current app's words: why it is held, and that nothing is received until it is resumed
    if (po.onHold) throw new DomainError(`${po.number} is on hold${po.holdReason ? ` (${po.holdReason})` : ''}; goods cannot be received against it until it is resumed.`, 409);
    if (!WITH_SUPPLIER.includes(po.status)) throw new DomainError(`${po.label} is ${po.status.replace(/_/g, ' ')}: nothing more is expected on it`, 409);
  }

  /**
   * The POs of a delivery, locked in a fixed order: the first and the others, of one supplier and plant, each open for
   * receipt (report 2026-12-01 item 18: one lorry, several POs)
   */
  private async posOf(ctx: Ctx, ids: (string | null | undefined)[]): Promise<Po[]> {
    const list = [...new Set(ids.filter((x): x is string => !!x))];
    if (list.length > 20) throw new DomainError('One gate entry takes at most 20 POs', 422);
    const locked = new Map<string, Po>();
    for (const id of [...list].sort()) locked.set(id, await this.pos.lock(ctx, id));
    const pos = list.map((id) => locked.get(id) as Po);
    for (const po of pos) this.assertOpenForReceipt(po);
    for (const po of pos.slice(1)) {
      if (po.supplierId !== pos[0].supplierId) throw new DomainError(`${po.number} is with another supplier than ${pos[0].number}: one gate entry takes the POs of one supplier`, 422);
      if (po.plantId !== pos[0].plantId) throw new DomainError(`${po.number} is for another plant than ${pos[0].number}`, 422);
    }
    return pos;
  }

  /** The lines checked against the POs: a line not on one (or no PO) makes the entry unordered */
  private classify(pos: Po[], input: GateLineInput[] | undefined) {
    if (!Array.isArray(input) || !input.length) throw new DomainError('List what the challan says is on board', 422);
    if (input.length > 200) throw new DomainError('A gate entry has at most 200 lines', 422);
    const po = pos[0] ?? null;
    const names = pos.map((p) => p.number).join(', ');
    let unordered = !po;
    const lines = input.map((l, i) => {
      const at = `Line ${i + 1}`;
      const linePo = l?.poLineId ? pos.find((p) => p.lines.some((x) => x.id === l.poLineId)) ?? null : null;
      const pl = linePo && l?.poLineId ? linePo.lines.find((x) => x.id === l.poLineId) ?? null : null;
      if (po && l?.poLineId && !pl) throw new DomainError(`${at} is not a line of ${names}`, 422);
      if (!pl) unordered = true;
      const quantity = Number(l?.challanQuantity ?? 0);
      if (!Number.isFinite(quantity) || quantity < 0) throw new DomainError(`${at}: the challan quantity is 0 or more`, 422);
      if (quantity > 1e7) throw new DomainError('A challan quantity cannot be more than 10,000,000; check the quantity', 422);
      if (pl) {
        // What is open on the PO line in its own unit (the whole line when nothing is open: an extra delivery)
        const factor = pl.factor;
        const openStock = Math.max(0, pl.quantityStock - pl.receivedStock - pl.closedShortStock) || pl.quantityStock;
        const open = Math.round((openStock / factor) * 1000) / 1000;
        const said = (v: number) => (pl.stockUom === 'Sheets' ? `${Math.round(v * factor)} ${pl.stockUom}` : `${v} ${pl.uom}`);
        if (quantity > CHALLAN_CAP_FACTOR * open + 1e-9) {
          throw new DomainError(`"${pl.itemName}": the challan says ${said(quantity)}, more than ${CHALLAN_CAP_FACTOR} times the ${said(open)} still open on ${linePo?.number}. Check the quantity on the challan.`, 422);
        }
      }
      const itemName = pl ? pl.itemName : text(l?.itemName, 200, `${at}: the item name`);
      if (!itemName) throw new DomainError('Every challan line needs the item name', 422);
      return { lineNo: i + 1, poLineId: pl?.id ?? null, itemName, uom: pl ? pl.uom : text(l?.uom, 20, `${at}: the unit`), challanQuantity: quantity };
    });
    if (!lines.some((l) => l.challanQuantity > 0)) throw new DomainError('Nothing on board: every challan quantity is 0. Enter what the challan says was delivered.', 422);
    return { lines, unordered };
  }

  private header(input: GateEntryInput) {
    const out: Record<string, unknown> = {};
    for (const k of HEADER) {
      if (!(k in input)) continue;
      const v = input[k];
      if (k === 'challanDate' || k === 'supplierInvoiceDate') out[k] = day(v, k === 'challanDate' ? 'The challan date' : 'The supplier invoice date');
      else if (k === 'packages') {
        if (v === null || v === undefined || v === '') out[k] = null;
        else if (!Number.isInteger(Number(v)) || Number(v) < 0) throw new DomainError('The number of packages is a whole number, 0 or more', 422);
        else out[k] = Number(v);
      } else out[k] = text(v, k === 'remarks' ? 500 : 100, k);
    }
    return out;
  }

  private async supplierAtGate(ctx: Ctx, supplierId: string) {
    const [s] = await ctx.tx.select().from(suppliers).where(eq(suppliers.id, supplierId)).limit(1);
    if (!s) throw new DomainError('Supplier not found', 404);
    return { name: s.name, snapshot: { name: s.name, code: s.code, gstin: s.gstin, stateCode: s.stateCode, address: s.address, city: s.city, pincode: s.pincode, email: s.email, phone: s.phone } };
  }

  /** The PO's supplier is the delivery's: never re-assigned silently */
  private async assertSameSupplier(ctx: Ctx, po: Po, supplierId: string | null | undefined) {
    if (!supplierId || supplierId === po.supplierId) return;
    const [s] = await ctx.tx.select({ name: suppliers.name }).from(suppliers).where(eq(suppliers.id, po.supplierId)).limit(1);
    throw new DomainError(`${po.number} is from ${s?.name ?? 'another supplier'}, not from the supplier chosen for this delivery. Pick that supplier, or one of this supplier's POs.`, 422);
  }

  async create(ctx: Ctx, input: GateEntryInput, actor?: Principal) {
    const pos = await this.posOf(ctx, [input.poId, ...(Array.isArray(input.poIds) ? input.poIds : [])]);
    const po = pos[0] ?? null;
    let plantId = po?.plantId ?? input.plantId ?? null;
    if (!plantId) throw new DomainError('Which plant is the delivery at? (plant)', 422);
    const [plant] = await ctx.tx.select({ id: plants.id, companyId: plants.companyId }).from(plants).where(eq(plants.id, plantId)).limit(1);
    if (!plant) throw new DomainError('Plant not found', 404);
    if (po && input.plantId && input.plantId !== po.plantId) throw new DomainError(`${po.number} is for another plant`, 422);
    plantId = plant.id;
    if (actor) assertCan(actor, WRITE, { companyId: plant.companyId, plantId }, 'record a delivery at the gate');
    if (po) await this.assertSameSupplier(ctx, po, input.supplierId);
    const supplierId = po?.supplierId ?? input.supplierId ?? null;
    const typed = text(input.supplierName, 200, 'The name on the challan');
    if (!supplierId && !typed) throw new DomainError('Say who the delivery is from (supplier, or the name on the challan)', 422);
    const known = supplierId ? await this.supplierAtGate(ctx, supplierId) : null;
    const { lines, unordered } = this.classify(pos, input.lines);
    const gateInAt = input.gateInAt ? new Date(input.gateInAt) : new Date();
    if (Number.isNaN(gateInAt.getTime())) throw new DomainError('The gate-in time is a date and time', 422);
    const head = this.header(input);
    await this.assertInvoiceOnce(ctx, { companyId: plant.companyId, supplierId, invoiceNo: head.supplierInvoiceNo as string | null, invoiceDate: head.supplierInvoiceDate as string | null, gateInAt });
    const id = randomUUID();
    await this.docs.register(ctx, { id, docType: GATE, companyId: plant.companyId, plantId, ...(po ? { from: { id: po.id, relation: 'arrived_as' } } : {}) });
    await ctx.tx.insert(gateEntries).values({
      id, tenantId: ctx.tenantId, companyId: plant.companyId, plantId, poId: po?.id ?? null, supplierId, supplierName: typed || (known?.name as string),
      supplierSnapshot: known?.snapshot ?? null, gateInAt, unordered, createdBy: ctx.userId, ...head,
    });
    await ctx.tx.insert(gateEntryLines).values(lines.map((l) => ({ tenantId: ctx.tenantId, gateEntryId: id, ...l, challanQuantity: String(l.challanQuantity) })));
    for (const other of pos.slice(1)) await this.docs.link(ctx, { fromId: other.id, toId: id, relation: 'arrived_as' });
    return this.get(ctx, id);
  }

  private async locked(ctx: Ctx, id: string) {
    await ctx.tx.execute(sql`select id from gate_entries where id = ${id} for update`);
    return this.get(ctx, id);
  }

  private assertOpen(entry: Awaited<ReturnType<GateEntryService['get']>>, what = 'it can no longer be changed') {
    if (entry.status !== 'open') throw new DomainError(`${entry.number} is ${entry.status}; ${what}.`, 409);
  }

  /** An open entry: header and lines as given (checked against its PO, which may be another of the same supplier's) */
  async update(ctx: Ctx, id: string, input: GateEntryInput, actor?: Principal) {
    const entry = await this.locked(ctx, id);
    if (actor) assertCan(actor, WRITE, { companyId: entry.companyId, plantId: entry.plantId }, `change ${entry.number}`);
    this.assertOpen(entry);
    const poId = input.poId !== undefined ? input.poId : entry.poId;
    const pos = await this.posOf(ctx, [poId, ...(input.poIds !== undefined ? (Array.isArray(input.poIds) ? input.poIds : []) : poId === entry.poId ? entry.poIds : [])]);
    const po = pos[0] ?? null;
    if (po) {
      if (entry.supplierId && entry.supplierId !== po.supplierId) {
        throw new DomainError(`${po.number} is with another supplier; ${entry.number} was recorded for a delivery from a different supplier. Pick one of that supplier's POs, or cancel this gate entry and record the delivery again.`, 422);
      }
      if (input.supplierId && input.supplierId !== po.supplierId) throw new DomainError(`${po.number} is with another supplier than the one given for ${entry.number}.`, 422);
      if (po.plantId !== entry.plantId) throw new DomainError(`${po.number} is for another plant`, 422);
    }
    const lineInput = input.lines ?? entry.lines.map((l) => ({ poLineId: l.poLineId, itemName: l.itemName, uom: l.uom, challanQuantity: l.challanQuantity }));
    const { lines, unordered } = this.classify(pos, lineInput);
    const supplierId = po?.supplierId ?? input.supplierId ?? entry.supplierId;
    const set: Record<string, unknown> = { ...this.header(input), poId: po?.id ?? null, supplierId, unordered, updatedAt: new Date() };
    if (supplierId && supplierId !== entry.supplierId) {
      const known = await this.supplierAtGate(ctx, supplierId);
      set.supplierSnapshot = known.snapshot;
      set.supplierName = text(input.supplierName, 200, 'The name on the challan') || known.name;
    } else if (input.supplierName !== undefined && text(input.supplierName, 200, 'The name on the challan')) set.supplierName = text(input.supplierName, 200, 'The name on the challan');
    await this.assertInvoiceOnce(ctx, {
      id, companyId: entry.companyId, supplierId: supplierId ?? null, gateInAt: new Date(entry.gateInAt),
      invoiceNo: ('supplierInvoiceNo' in set ? set.supplierInvoiceNo : entry.supplierInvoiceNo) as string | null,
      invoiceDate: ('supplierInvoiceDate' in set ? set.supplierInvoiceDate : entry.supplierInvoiceDate) as string | null,
    });
    const changes = Object.entries(set).filter(([k, v]) => k !== 'updatedAt' && k !== 'supplierSnapshot' && (entry as Record<string, unknown>)[k] !== v).map(([field, to]) => ({ field, from: (entry as Record<string, unknown>)[field] ?? null, to }));
    const before = entry.lines.map((l) => ({ poLineId: l.poLineId, itemName: l.itemName, challanQuantity: l.challanQuantity }));
    const after = lines.map((l) => ({ poLineId: l.poLineId, itemName: l.itemName, challanQuantity: l.challanQuantity }));
    if (JSON.stringify(before) !== JSON.stringify(after)) changes.push({ field: 'lines', from: before, to: after });
    await ctx.tx.update(gateEntries).set(set).where(eq(gateEntries.id, id));
    await ctx.tx.delete(gateEntryLines).where(eq(gateEntryLines.gateEntryId, id));
    await ctx.tx.insert(gateEntryLines).values(lines.map((l) => ({ tenantId: ctx.tenantId, gateEntryId: id, ...l, challanQuantity: String(l.challanQuantity) })));
    for (const p of pos.filter((x) => !entry.poIds.includes(x.id))) await this.docs.link(ctx, { fromId: p.id, toId: id, relation: 'arrived_as' });
    if (changes.length) await this.audit.record(ctx, { docType: GATE, docId: id, action: 'update', changes });
    return this.get(ctx, id);
  }

  /** An unordered delivery tied to the supplier's own PO: every line then on it */
  async linkPo(ctx: Ctx, id: string, input: { poId?: string; poIds?: string[]; lines?: GateLineInput[] }, actor?: Principal) {
    const entry = await this.locked(ctx, id);
    if (actor) assertCan(actor, WRITE, { companyId: entry.companyId, plantId: entry.plantId }, `link ${entry.number} to a PO`);
    if (entry.status !== 'open') throw new DomainError(`${entry.number} is ${entry.status}.`, 409);
    if (!input.poId) throw new DomainError('Which PO is the delivery for?', 422);
    const pos = await this.posOf(ctx, [input.poId, ...(Array.isArray(input.poIds) ? input.poIds : [])]);
    const po = pos[0];
    if (entry.supplierId && entry.supplierId !== po.supplierId) throw new DomainError(`${po.number} is with another supplier`, 422);
    if (po.plantId !== entry.plantId) throw new DomainError(`${po.number} is for another plant`, 422);
    const { lines, unordered } = this.classify(pos, input.lines ?? entry.lines.map((l) => ({ poLineId: l.poLineId, itemName: l.itemName, uom: l.uom, challanQuantity: l.challanQuantity })));
    if (unordered) throw new DomainError(`Some challan lines are not on ${pos.map((p) => p.number).join(', ')}; map each line to a PO line, or send the delivery back.`, 422);
    const set: Record<string, unknown> = { poId: po.id, supplierId: po.supplierId, unordered: false, updatedAt: new Date() };
    if (entry.supplierId !== po.supplierId) {
      const known = await this.supplierAtGate(ctx, po.supplierId);
      set.supplierSnapshot = known.snapshot;
      set.supplierName = entry.supplierName || known.name;
    }
    await ctx.tx.update(gateEntries).set(set).where(eq(gateEntries.id, id));
    await ctx.tx.delete(gateEntryLines).where(eq(gateEntryLines.gateEntryId, id));
    await ctx.tx.insert(gateEntryLines).values(lines.map((l) => ({ tenantId: ctx.tenantId, gateEntryId: id, ...l, challanQuantity: String(l.challanQuantity) })));
    for (const p of pos) await this.docs.link(ctx, { fromId: p.id, toId: id, relation: 'arrived_as' });
    await this.audit.record(ctx, { docType: GATE, docId: id, action: 'update', changes: [{ field: 'po', from: entry.poNumber, to: pos.map((p) => p.number).join(', ') }, { field: 'unordered', from: entry.unordered, to: false }] });
    return this.get(ctx, id);
  }

  /** Refused at the gate (nothing received, nothing in stock), with the reason */
  async returnAtGate(ctx: Ctx, id: string, reason: string, actor?: Principal) {
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Give the reason for sending the delivery back (at least ${MIN_REASON} characters)`, 422);
    const entry = await this.locked(ctx, id);
    if (actor) assertCan(actor, WRITE, { companyId: entry.companyId, plantId: entry.plantId }, `send ${entry.number} back`);
    if (entry.status !== 'open') throw new DomainError('Only an open gate entry can be sent back', 409);
    await this.docs.transition(ctx, { id, action: 'return', reason: why });
    await ctx.tx.update(gateEntries).set({ returnReason: why, returnedAt: new Date(), returnedBy: ctx.userId, updatedAt: new Date() }).where(eq(gateEntries.id, id));
    return this.get(ctx, id);
  }

  async cancel(ctx: Ctx, id: string, reason: string, actor?: Principal) {
    const why = String(reason ?? '').trim();
    if (why.length < MIN_REASON) throw new DomainError(`Give the reason for cancelling (at least ${MIN_REASON} characters)`, 422);
    const entry = await this.locked(ctx, id);
    if (actor) assertCan(actor, WRITE, { companyId: entry.companyId, plantId: entry.plantId }, `cancel ${entry.number}`);
    if (entry.status !== 'open') throw new DomainError('Only an open gate entry can be cancelled (a received one is cancelled through its GRN)', 409);
    await this.docs.transition(ctx, { id, action: 'cancel', reason: why });
    await ctx.tx.update(gateEntries).set({ returnReason: why, updatedAt: new Date() }).where(eq(gateEntries.id, id));
    return this.get(ctx, id);
  }

  /**
   * A GRN made from the entry takes it (received): refused when it is not open, unordered or for another PO. Answers
   * the challan's header and quantities per PO line (the GRN fills what it was not given)
   */
  async claimForGrn(ctx: Ctx, id: string, poIds: string[], _grnId: string) {
    const [exists] = await ctx.tx.select({ id: gateEntries.id }).from(gateEntries).where(eq(gateEntries.id, id)).limit(1);
    if (!exists) throw new DomainError('Gate entry not found', 404);
    const entry = await this.locked(ctx, id);
    if (entry.status !== 'open') throw new DomainError(`${entry.number} is ${entry.status}; a GRN cannot be made from it.`, 409);
    if (entry.unordered) throw new DomainError(`${entry.number} is an unordered delivery; link it to a PO first, or send it back.`, 409);
    // Every PO the entry's goods are on is on the GRN (one lorry of several POs: one GRN takes them all)
    const missing = entry.poIds.filter((p) => !poIds.includes(p));
    if (!entry.poId || !poIds.includes(entry.poId) || missing.length) {
      throw new DomainError(`${entry.number} is for ${entry.poNumber ?? 'another purchase order'}: ${missing.length && entry.poIds.length > 1 ? 'receive all its POs\' goods on the GRN' : 'it is for another purchase order'}`, 422);
    }
    // A safeguard: what came in at one plant's gate is received at that plant
    const po = await this.pos.get(ctx, entry.poId);
    if (po.plantId !== entry.plantId) throw new DomainError(`${po.number} is for another plant`, 422);
    await this.docs.transition(ctx, { id, action: 'receive' });
    return {
      id, number: entry.number, challanNo: entry.challanNo, challanDate: entry.challanDate, vehicleNo: entry.vehicleNo, lrNo: entry.lrNo,
      challanByLine: new Map(entry.lines.filter((l) => l.poLineId).map((l) => [l.poLineId as string, l.challanQuantity])),
    };
  }

  /** The GRN that took it (after the GRN is saved), in the document flow */
  async linkGrn(ctx: Ctx, id: string, grnId: string) {
    await ctx.tx.update(gateEntries).set({ grnId, updatedAt: new Date() }).where(eq(gateEntries.id, id));
    await this.docs.link(ctx, { fromId: id, toId: grnId, relation: 'received_as' });
  }

  /** The GRN that took it was cancelled before its QC was posted: the entry is open again */
  async releaseFromGrn(ctx: Ctx, id: string, grnId: string) {
    const entry = await this.locked(ctx, id);
    if (entry.status !== 'received' || entry.grnId !== grnId) return;
    await this.docs.transition(ctx, { id, action: 'release', reason: 'its GRN was cancelled' });
    await ctx.tx.update(gateEntries).set({ grnId: null, updatedAt: new Date() }).where(eq(gateEntries.id, id));
  }

  /** The numbers of the gate entries still open (not received, returned or cancelled) for a PO: on the entry or on one of its lines */
  async openNumbersForPo(ctx: Ctx, poId: string): Promise<string[]> {
    const res = await ctx.tx.execute<{ number: string }>(sql`
      select distinct d.number from gate_entries g join documents d on d.id = g.id
      where d.status = 'open' and (g.po_id = ${poId} or exists (select 1 from gate_entry_lines gl join po_lines pl on pl.id = gl.po_line_id where gl.gate_entry_id = g.id and pl.po_id = ${poId}))
      order by d.number`);
    return res.rows.map((r) => r.number);
  }

  async get(ctx: Ctx, id: string) {
    const [entry] = await this.viewsOf(ctx, [id]);
    if (!entry) throw new DomainError('Gate entry not found', 404);
    return entry;
  }

  /** The entries as get answers them, in the order given: one query each for the headers, documents and lines */
  private async viewsOf(ctx: Ctx, ids: string[]) {
    if (!ids.length) return [];
    const heads = await ctx.tx.select().from(gateEntries).where(inArray(gateEntries.id, ids));
    const allLines = await ctx.tx.select().from(gateEntryLines).where(inArray(gateEntryLines.gateEntryId, ids)).orderBy(asc(gateEntryLines.lineNo));
    // Each line's PO (one entry may carry several POs of the supplier)
    const lineIds = [...new Set(allLines.map((l) => l.poLineId).filter((v): v is string => !!v))];
    const poOfLine = new Map(lineIds.length ? (await ctx.tx.select({ id: poLines.id, poId: poLines.poId }).from(poLines).where(inArray(poLines.id, lineIds))).map((r) => [r.id, r.poId]) : []);
    const refs = [...new Set([...ids, ...heads.flatMap((h) => [h.poId, h.grnId]), ...poOfLine.values()].filter((v): v is string => !!v))];
    const docs = await ctx.tx.select({ id: documents.id, docType: documents.docType, number: documents.number, status: documents.status }).from(documents).where(inArray(documents.id, refs));
    const ref = (rid: string | null) => docs.find((o) => o.id === rid) ?? null;
    return ids.map((id) => heads.find((h) => h.id === id)).filter((h): h is (typeof heads)[number] => !!h).map((h) => {
      const mine = allLines.filter((l) => l.gateEntryId === h.id);
      const poIds = [...new Set([h.poId, ...mine.map((l) => (l.poLineId ? poOfLine.get(l.poLineId) ?? null : null))].filter((v): v is string => !!v))];
      return this.viewOf(h, ref, mine, poIds);
    });
  }

  private viewOf(h: typeof gateEntries.$inferSelect, ref: (id: string | null) => { docType: string; number: string | null; status: string } | null, lines: (typeof gateEntryLines.$inferSelect)[], poIds: string[] = h.poId ? [h.poId] : []) {
    const id = h.id;
    const own = ref(id) as { docType: string; number: string | null; status: string };
    const doc = { label: this.docs.labelOf(own.docType, own.number), status: own.status };
    // Left open on a PO that takes nothing more (owner 2026-11-26: a second lorry's entry stayed open after the GRN of the
    // first took the whole PO): said, with what to do, on the entry and in the list
    const po = ref(h.poId);
    const stranded = doc.status === 'open' && !h.unordered && po && !WITH_SUPPLIER.includes(po.status)
      ? `${po.number} is ${po.status.replace(/_/g, ' ')}: nothing more is taken in on it. Send these goods back (Return at gate) or cancel this entry, with the reason`
      : null;
    return {
      id, number: doc.label, status: doc.status, companyId: h.companyId, plantId: h.plantId, poId: h.poId, poIds,
      // Every PO's number, comma-joined (one entry may carry several POs of the supplier)
      poNumber: poIds.length ? poIds.map((p) => ref(p)?.number ?? 'Draft PO').join(', ') : null, poNumbers: poIds.map((p) => ref(p)?.number ?? null), poStatus: ref(h.poId)?.status ?? null,
      supplierId: h.supplierId, supplierName: h.supplierName, supplierSnapshot: h.supplierSnapshot as Record<string, unknown> | null, gateInAt: h.gateInAt,
      vehicleNo: h.vehicleNo, driverName: h.driverName, driverPhone: h.driverPhone, transporterName: h.transporterName, lrNo: h.lrNo, challanNo: h.challanNo, challanDate: h.challanDate,
      supplierInvoiceNo: h.supplierInvoiceNo, supplierInvoiceDate: h.supplierInvoiceDate, packages: h.packages, unordered: h.unordered, grnId: h.grnId,
      grnNumber: ref(h.grnId)?.number ?? null, grnStatus: ref(h.grnId)?.status ?? null, returnReason: h.returnReason, returnedAt: h.returnedAt, returnedBy: h.returnedBy, remarks: h.remarks,
      createdBy: h.createdBy, createdAt: h.createdAt, updatedAt: h.updatedAt, stranded,
      lines: lines.map((l) => ({ id: l.id, lineNo: l.lineNo, poLineId: l.poLineId, itemName: l.itemName, uom: l.uom, challanQuantity: Number(l.challanQuantity) })),
    };
  }

  private where(query: GateListQuery, scope: DataScope): SQL | undefined {
    const parts: (SQL | undefined)[] = [inScope(scope, gateEntries.companyId, gateEntries.plantId)];
    const statuses = (query.status || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (statuses.length) parts.push(inArray(documents.status, statuses));
    if (query.unordered === 'true' || query.unordered === 'false') parts.push(eq(gateEntries.unordered, query.unordered === 'true'));
    if (query.poId) parts.push(sql`(${gateEntries.poId} = ${query.poId} or exists (select 1 from gate_entry_lines gl join po_lines pl on pl.id = gl.po_line_id where gl.gate_entry_id = ${qualified(gateEntries.id)} and pl.po_id = ${query.poId}))`);
    // The text as typed (a "(" or "%" is searched for, never run as a pattern)
    if (query.q?.trim()) {
      const like = `%${query.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      parts.push(or(ilike(documents.number, like), ilike(gateEntries.vehicleNo, like), ilike(gateEntries.challanNo, like), ilike(gateEntries.supplierName, like)));
    }
    return and(...parts.filter((p): p is SQL => !!p));
  }

  /** The list: the latest gate-in first */
  async list(ctx: Ctx, query: GateListQuery, scope: DataScope, paging: Paging) {
    const where = this.where(query, scope);
    const rows = await ctx.tx.select({ id: gateEntries.id }).from(gateEntries).innerJoin(documents, eq(documents.id, gateEntries.id)).where(where)
      .orderBy(desc(gateEntries.gateInAt), desc(gateEntries.createdAt)).limit(paging.limit).offset(paging.offset);
    const [{ n }] = await ctx.tx.select({ n: sql<number>`count(*)::int` }).from(gateEntries).innerJoin(documents, eq(documents.id, gateEntries.id)).where(where);
    // The page's rows read together (was one get per row: four queries each)
    const data = await this.viewsOf(ctx, rows.map((r) => r.id));
    return paged(data, n, paging);
  }

  /** Per status, for the list's buttons */
  async counts(ctx: Ctx, scope: DataScope) {
    const rows = await ctx.tx.select({ status: documents.status, n: sql<number>`count(*)::int` }).from(gateEntries).innerJoin(documents, eq(documents.id, gateEntries.id))
      .where(inScope(scope, gateEntries.companyId, gateEntries.plantId)).groupBy(documents.status);
    const byStatus: Record<string, number> = { open: 0, received: 0, returned: 0, cancelled: 0 };
    for (const r of rows) byStatus[r.status] = r.n;
    return { total: rows.reduce((t, r) => t + r.n, 0), byStatus };
  }

  /** The rights its routes check */
  static readonly READ = READ;
  static readonly WRITE = WRITE;
}
