import { Injectable } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';
import { machines, materialCalculationSnapshots } from '../../db/schema';
import type { JobCardProcess, JobCardRow } from '../../db/schema/production';
import { ItemsService } from '../masters/items.service';
import { MaterialRulesService } from '../masters/material-rules.service';
import { UNITS } from '../masters/domain/units';
import { OperationKind, operationsAsked } from '../masters/domain/operations';
import { calculateJob, CALCULATOR_VERSION, CalcRow } from './domain/job-calculation';
import { JobSheetService } from './job-sheet.service';

/** The same content reads the same: the database keeps JSON's keys in an order of its own */
const sameKeys = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(sameKeys);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).sort(([x], [y]) => x.localeCompare(y)).map(([k, x]) => [k, sameKeys(x)]));
  return v;
};
const contentOf = (v: unknown) => JSON.stringify(sameKeys(JSON.parse(JSON.stringify(v))));

const roundUp = (quantity: number, uom: string) => {
  const step = 10 ** (UNITS[uom]?.decimals ?? 3);
  return Math.ceil(quantity * step - 1e-9) / step;
};

export interface CalcCard {
  id: string; plantId: string; sheetId: string; sheetRevision: number; paperItemId: string; paperName: string; paperCut: number; paperSheets: number; sheetQuantity: number; wastage: number; machineId: string | null;
  process: JobCardProcess; rows: (JobCardRow & { id: string })[]; plannedOperations: Record<string, unknown>[] | null; planBlocks: string[] | null;
}

/**
 * A job's material calculation (final flow stage 9), kept frozen. Made when its Job Card is, and again when what it reads
 * changes: only then is there a new revision, so a snapshot always says what the figures came from.
 */
@Injectable()
export class JobCalculationService {
  constructor(
    private readonly items: ItemsService,
    private readonly rules: MaterialRulesService,
    private readonly sheets: JobSheetService,
  ) {}

  /** The calculation now, a new revision if anything in it moved. The ink comes from the card, the one that works it out */
  async snapshot(ctx: Ctx, card: CalcCard, ink: { lines: { itemId: string; quantity: number; for: string[]; specification?: string }[]; skipped: string[] }) {
    const paper = await this.items.get(ctx, card.paperItemId);
    const a = paper.attributes as { widthIn?: number; lengthIn?: number; gsm?: number };
    const rows: CalcRow[] = card.rows.map((r) => ({
      rowId: r.id, sobId: r.sobId, orderNumber: r.orderNumber, productName: r.productName, ups: r.ups, productionQty: r.productionQty, piecesPerPack: r.piecesPerPack ?? null,
      separatedWidthIn: r.separatedWidthIn ?? null, separatedLengthIn: r.separatedLengthIn ?? null,
    }));
    const inkNamed = [];
    for (const l of ink.lines) inkNamed.push({ itemId: l.itemId, quantity: l.quantity, for: l.specification ? [l.specification] : l.for, itemName: (await this.items.get(ctx, l.itemId)).name });
    const rules = await this.rules.active(ctx);
    const [press] = card.machineId ? await ctx.tx.select({ maxColours: machines.maxColours }).from(machines).where(eq(machines.id, card.machineId)).limit(1) : [];
    const printingSheets = card.sheetQuantity + card.wastage;
    const planned = (card.plannedOperations ?? []).map((o) => ({ operation: o.operation as OperationKind, sobId: (o.sobId as string | null) ?? null, plannedIn: Number(o.plannedIn) }));
    // No steps planned yet (no routing): what the process asks, on the sheet's own quantities, so the rules still answer
    const steps = planned.length ? planned : operationsAsked({ paperCut: card.paperCut, sobs: card.process.sobs }).operations.map((o) => ({ operation: o.operation, sobId: null, plannedIn: printingSheets }));
    const done = calculateJob({
      paper: { itemId: card.paperItemId, name: card.paperName, gsm: a.gsm ?? null }, paperSheets: card.paperSheets, printingSheets, paperCut: card.paperCut,
      sheetAreaSqm: a.widthIn && a.lengthIn ? (a.widthIn * 0.0254 * a.lengthIn * 0.0254) / card.paperCut : null, coloursPerPass: press?.maxColours ?? null,
      sobs: card.process.sobs, rows, steps, planned: planned.length > 0, rules, ink: inkNamed, roundUp, planBlocks: card.planBlocks ?? [],
    });
    const sheet = await this.sheets.get(ctx, card.sheetId);
    const pdf = (r: typeof sheet.frontInk) => (r ? { fileName: r.fileName, sha256: r.sha256 } : null);
    const inputs = {
      sheetRevision: card.sheetRevision, paperSheets: card.paperSheets, sheetQuantity: card.sheetQuantity, wastage: card.wastage, paperCut: card.paperCut, machineId: card.machineId,
      front: pdf(sheet.frontInk), back: pdf(sheet.backInk), rules: rules.map((x) => x.id).sort(),
      rows: rows.map((r) => ({ orderNumber: r.orderNumber, ups: r.ups, productionQty: r.productionQty, piecesPerPack: r.piecesPerPack, separatedWidthIn: r.separatedWidthIn, separatedLengthIn: r.separatedLengthIn })),
      steps,
    };
    // A material no longer in use is never asked: said, and a person answers it
    const lines = [];
    const notes = [...done.notes, ...ink.skipped];
    const unanswered = [...done.unanswered];
    for (const l of done.lines) {
      if ((await this.items.get(ctx, l.itemId)).status === 1) { lines.push(l); continue; }
      notes.push(`${l.how}: ${l.itemName} is inactive`);
      unanswered.push(`${l.itemName} is inactive: ${l.orderNumber ?? 'the job'} can't ask it`);
    }
    const [latest] = await ctx.tx.select().from(materialCalculationSnapshots).where(eq(materialCalculationSnapshots.cardId, card.id)).orderBy(desc(materialCalculationSnapshots.revision)).limit(1);
    const same = latest && latest.calculatorVersion === CALCULATOR_VERSION && contentOf([latest.inputs, latest.lines, latest.unanswered]) === contentOf([inputs, lines, unanswered]);
    if (same) return latest;
    const [made] = await ctx.tx.insert(materialCalculationSnapshots).values({
      tenantId: ctx.tenantId, cardId: card.id, revision: (latest?.revision ?? 0) + 1, calculatorVersion: CALCULATOR_VERSION, sheetRevision: card.sheetRevision, inputs,
      lines: lines as unknown as Record<string, unknown>[], unanswered, notes, shares: done.shares, state: unanswered.length ? 'review' : 'approved', createdBy: ctx.userId,
    }).returning();
    return made;
  }

  /** The latest calculation of a card and its earlier revisions, newest first */
  async ofCard(ctx: Ctx, cardId: string) {
    const list = await ctx.tx.select().from(materialCalculationSnapshots).where(and(eq(materialCalculationSnapshots.cardId, cardId))).orderBy(desc(materialCalculationSnapshots.revision));
    const [latest] = list;
    return { latest: latest ?? null, revisions: list.map((s) => ({ revision: s.revision, state: s.state, createdAt: s.createdAt })) };
  }
}
