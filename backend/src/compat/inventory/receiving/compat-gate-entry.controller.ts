import { assertFresh, versionOf } from '../../compat-version';
import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { parsePaging } from '../../../common/paging';
import { assertCan, Principal } from '../../../core/authz/authz';
import { DomainError } from '../../../core/domain-error';
import type { Ctx } from '../../../db/db.service';
import { DbService } from '../../../db/db.service';
import { gateEntries, items, poLines, purchaseOrders, suppliers } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { GateEntryInput, GateEntryService, GateLineInput } from '../../../modules/receiving/gate-entry.service';
import { PoService } from '../../../modules/purchasing/po.service';
import { scopeOfAny } from '../../../core/authz/data-scope';
import { CompatController, CompatError, oldOk, OldStatus } from '../../compat-http';
import { mongoIds } from '../../compat-shapes';
import { oldPoStatus } from '../po/old-po';
import { countedInSheets, mergedPo, oldGrnStatus } from './old-receiving';
import { eq, inArray } from 'drizzle-orm';
import { roundTo } from '../../../common/numbers';
import { dayOf, defaultOrg, idIn, L, pageOf, people, person, read, refId, run, supplierRefs } from '../shared';

const READ = 'grn_read';
const WRITE = 'grn_create';
type Body = Record<string, unknown>;
type Entry = Awaited<ReturnType<GateEntryService['get']>>;
type Po = Awaited<ReturnType<PoService['get']>>;
type OldLine = { poItemId?: unknown; itemName?: unknown; unit?: unknown; challanQty?: unknown };

const text = (v: unknown) => (typeof v === 'string' ? v : v === null ? null : undefined);
const has = (b: Body, k: string) => Object.prototype.hasOwnProperty.call(b, k);
/** A PO line by the id the screens keep (24-hex legacy id, or the full UUID) */
const poLineOf = (po: Po | null, id: unknown) => {
  const given = refId(id);
  if (!po || !given) return null;
  return po.lines.find((x) => x.id === given || x.id.replace(/-/g, '').startsWith(given.toLowerCase())) ?? null;
};

/**
 * Gate entries (the current app's /admin/inventory/gate-entries, GateEntry.jsx / GateEntryForm.jsx) on the platform's
 * GateEntryService: the lorry at the gate before any stock moves, linked to a PO or unordered, sent back or received
 * by one GRN. Shapes and words as the current app (gateEntryNumber, entryStatus open / received / returned / cancelled,
 * items [{ poItemId, itemName, unit, challanQty }], purchaseOrder / supplier / grn populated). The current form's
 * clientRequestId (a double click returns the same entry) is not kept: the form is disabled while it saves.
 */
@CompatController('inventory/gate-entries')
export class CompatGateEntryController {
  constructor(
    private readonly db: DbService,
    private readonly gates: GateEntryService,
    private readonly pos: PoService,
  ) {}

  private async old(ctx: Ctx, e: Entry) {
    const [who, refs] = await Promise.all([people(ctx, [e.createdBy, e.returnedBy]), supplierRefs(ctx, [e.supplierId])]);
    const s = e.supplierId ? refs.get(e.supplierId) : null;
    // Paper bought by weight: its challan in sheets, as it is counted (Kg is said on the RFQ and the PO only)
    const poLineIds = e.lines.map((l) => l.poLineId).filter((x): x is string => !!x);
    const bought = new Map(poLineIds.length ? (await ctx.tx.select({ id: poLines.id, uom: poLines.uom, factor: poLines.factor, stockUom: items.stockUom }).from(poLines)
      .innerJoin(items, eq(items.id, poLines.itemId)).where(inArray(poLines.id, poLineIds))).map((r) => [r.id, r]) : []);
    const saidIn = (l: Entry['lines'][number]) => {
      const pl = bought.get(l.poLineId ?? '');
      return pl && countedInSheets(pl.stockUom, pl.uom) ? { unit: pl.stockUom, challanQty: Math.round(l.challanQuantity * Number(pl.factor)) } : { unit: l.uom, challanQty: l.challanQuantity };
    };
    return {
      _id: L(e.id), id: L(e.id), gateEntryNumber: e.number, entryStatus: e.status, unordered: e.unordered,
      supplier: s ? { _id: s._id, supplierName: s.supplierName } : null, supplierName: e.supplierName, supplierSnapshot: e.supplierSnapshot,
      purchaseOrder: e.poId ? { _id: L(e.poId), poNumber: e.poNumber, poStatus: e.poStatus ? oldPoStatus(e.poStatus) : null } : null,
      // Every PO on the lorry (report 2026-12-01 item 18): the first is purchaseOrder
      purchaseOrders: e.poIds.map((pid, i) => ({ _id: L(pid), poNumber: e.poNumbers[i] ?? null })),
      gateInAt: e.gateInAt, vehicleNumber: e.vehicleNo, driverName: e.driverName, driverPhone: e.driverPhone, transporterName: e.transporterName, lrNumber: e.lrNo,
      challanNumber: e.challanNo, challanDate: e.challanDate, supplierInvoiceNo: e.supplierInvoiceNo, supplierInvoiceDate: e.supplierInvoiceDate, numberOfPackages: e.packages,
      items: e.lines.map((l) => ({ _id: L(l.id), poItemId: l.poLineId ? L(l.poLineId) : null, itemName: l.itemName, ...saidIn(l) })),
      grn: e.grnId ? { _id: L(e.grnId), grnNumber: e.grnNumber, grnStatus: e.grnStatus ? oldGrnStatus(e.grnStatus) : null } : null,
      returnReason: e.returnReason, returnedAt: e.returnedAt, returnedBy: person(who, e.returnedBy), remarks: e.remarks, status: 1, stranded: e.stranded,
      createdBy: person(who, e.createdBy), createdAt: e.createdAt, updatedAt: e.updatedAt, __v: versionOf(e.updatedAt),
    };
  }

  /** The current form's body as the platform's input (only the fields it sent: an edit changes what it names) */
  private async input(ctx: Ctx, b: Body, current?: Entry): Promise<GateEntryInput> {
    const out: GateEntryInput = {};
    if (has(b, 'purchaseOrder')) out.poId = refId(b.purchaseOrder) ? await idIn(ctx.tx, purchaseOrders, b.purchaseOrder, 'Purchase order not found') : null;
    // More POs of the supplier on the same lorry (Get items from POs): purchaseOrders [ids]
    if (Array.isArray(b.purchaseOrders)) out.poIds = await Promise.all((b.purchaseOrders as unknown[]).filter((x) => refId(x)).map((x) => idIn(ctx.tx, purchaseOrders, x, 'Purchase order not found')));
    if (refId(b.supplier)) out.supplierId = await idIn(ctx.tx, suppliers, b.supplier, 'Supplier not found');
    if (has(b, 'supplierName')) out.supplierName = text(b.supplierName);
    if (has(b, 'gateInAt') && b.gateInAt) out.gateInAt = String(b.gateInAt);
    const map: [string, keyof GateEntryInput][] = [['vehicleNumber', 'vehicleNo'], ['driverName', 'driverName'], ['driverPhone', 'driverPhone'], ['transporterName', 'transporterName'],
      ['lrNumber', 'lrNo'], ['challanNumber', 'challanNo'], ['supplierInvoiceNo', 'supplierInvoiceNo'], ['remarks', 'remarks']];
    for (const [from, to] of map) if (has(b, from)) (out as Record<string, unknown>)[to] = text(b[from]);
    if (has(b, 'challanDate')) out.challanDate = dayOf(b.challanDate);
    if (has(b, 'supplierInvoiceDate')) out.supplierInvoiceDate = dayOf(b.supplierInvoiceDate);
    if (has(b, 'numberOfPackages')) out.packages = b.numberOfPackages === '' || b.numberOfPackages === null || b.numberOfPackages === undefined ? null : Number(b.numberOfPackages);
    if (Array.isArray(b.items)) {
      const poId = out.poId !== undefined ? out.poId : current?.poId ?? null;
      const ids = poId ? [poId, ...(out.poIds ?? (current?.poId === poId ? current.poIds : []))] : [];
      out.lines = this.lines(ids.length ? mergedPo(await Promise.all([...new Set(ids)].map((x) => this.pos.get(ctx, x)))) : null, b.items as OldLine[]);
    }
    return out;
  }

  private lines(po: Po | null, items: OldLine[]): GateLineInput[] {
    return items.map((l, i) => {
      const pl = poLineOf(po, l?.poItemId);
      if (refId(l?.poItemId) && po && !pl) throw new CompatError(400, `Line ${i + 1} is not a line of ${po.label}`);
      const said = Number(l?.challanQty) || 0;
      const sheets = pl && countedInSheets(pl.stockUom, pl.uom) && text(l?.unit) === pl.stockUom;
      return { poLineId: pl?.id ?? null, itemName: text(l?.itemName) ?? null, uom: text(l?.unit) ?? null, challanQuantity: sheets ? roundTo(said / pl.factor, 3) : said };
    });
  }

  /** A platform refusal as the current app answers it (400; not found 404, a missing right 403) */
  private wrap = <T>(p: Promise<T>) => p.catch((e) => {
    if (e instanceof DomainError) throw new CompatError(e.httpStatus === 404 ? 404 : e.httpStatus === 403 ? 403 : 400, e.message);
    throw e;
  });

  @Get('counts')
  @RequirePermission(READ)
  async counts(@Auth() who: Principal) {
    return oldOk('Gate entry counts', await read(this.db, who, (ctx) => this.gates.counts(ctx, scopeOfAny(who, [READ]))));
  }

  /** ?entryStatus=<one or a list>, ?unordered, ?search (number, vehicle, challan, supplier), page, limit; the latest first */
  @Get()
  @RequirePermission(READ)
  async list(@Auth() who: Principal, @Query() query: Record<string, string>) {
    return oldOk('Gate entries', await read(this.db, who, async (ctx) => {
      const q = { q: query.search || undefined, status: query.entryStatus || undefined, unordered: query.unordered || undefined };
      const page = await pageOf({ page: query.page, limit: query.limit }, (p, limit) => this.gates.list(ctx, q, scopeOfAny(who, [READ]), parsePaging({ page: p, limit })));
      const data = [];
      for (const e of page.data) data.push(await this.old(ctx, e));
      return mongoIds({ data, pagination: { ...page.pagination, pages: page.pagination.totalPages } });
    }));
  }

  @Get(':id')
  @RequirePermission(READ)
  async get(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Gate entry', await run(this.db, who, async (ctx) => {
      const e = await this.gates.get(ctx, await idIn(ctx.tx, gateEntries, id, 'Gate entry not found'));
      assertCan(who, READ, { companyId: e.companyId, plantId: e.plantId }, 'see this gate entry');
      return mongoIds(await this.old(ctx, e));
    }));
  }

  /** A delivery with no PO is at the tenant's first plant (the current app has no plants) */
  @Post()
  @RequirePermission(WRITE)
  @OldStatus({ 409: 400, 422: 400 })
  async create(@Auth() who: Principal, @Body() body: Body) {
    return oldOk('Gate entry recorded', await run(this.db, who, async (ctx) => {
      const input = await this.input(ctx, body || {});
      if (!input.poId) input.plantId = (await defaultOrg(ctx)).plantId;
      return mongoIds(await this.old(ctx, await this.wrap(this.gates.create(ctx, input, who))));
    }));
  }

  @Put(':id')
  @RequirePermission(WRITE)
  @OldStatus({ 409: 400, 422: 400 })
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Gate entry updated', await run(this.db, who, async (ctx) => {
      const gateId = await idIn(ctx.tx, gateEntries, id, 'Gate entry not found');
      // Saved on an older copy than someone else's save: refused (the form sends the __v it loaded, the current app's #63)
      const current = await this.gates.get(ctx, gateId);
      await assertFresh(ctx, 'gate_entries', gateId, body, current.number ?? 'This gate entry');
      const input = await this.input(ctx, body || {}, current);
      return mongoIds(await this.old(ctx, await this.wrap(this.gates.update(ctx, gateId, input, who))));
    }));
  }

  @Post(':id/link-po')
  @HttpCode(200)
  @RequirePermission(WRITE)
  @OldStatus({ 409: 400, 422: 400 })
  async linkPo(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Linked to the purchase order', await run(this.db, who, async (ctx) => {
      const gateId = await idIn(ctx.tx, gateEntries, id, 'Gate entry not found');
      const poId = await idIn(ctx.tx, purchaseOrders, body?.purchaseOrder, 'Purchase order not found');
      const poIds = Array.isArray(body?.purchaseOrders) ? await Promise.all((body.purchaseOrders as unknown[]).filter((x) => refId(x)).map((x) => idIn(ctx.tx, purchaseOrders, x, 'Purchase order not found'))) : [];
      const lines = Array.isArray(body?.items) ? this.lines(mergedPo(await Promise.all([...new Set([poId, ...poIds])].map((x) => this.pos.get(ctx, x)))), body.items as OldLine[]) : undefined;
      return mongoIds(await this.old(ctx, await this.wrap(this.gates.linkPo(ctx, gateId, { poId, poIds, lines }, who))));
    }));
  }

  @Post(':id/return')
  @HttpCode(200)
  @RequirePermission(WRITE)
  @OldStatus({ 409: 400, 422: 400 })
  async returnAtGate(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Delivery sent back at the gate', await run(this.db, who, async (ctx) => {
      const gateId = await idIn(ctx.tx, gateEntries, id, 'Gate entry not found');
      return mongoIds(await this.old(ctx, await this.wrap(this.gates.returnAtGate(ctx, gateId, String(body?.reason ?? ''), who))));
    }));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(WRITE)
  @OldStatus({ 409: 400, 422: 400 })
  async cancel(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Gate entry cancelled', await run(this.db, who, async (ctx) => {
      const gateId = await idIn(ctx.tx, gateEntries, id, 'Gate entry not found');
      return mongoIds(await this.old(ctx, await this.wrap(this.gates.cancel(ctx, gateId, String(body?.reason ?? ''), who))));
    }));
  }
}
