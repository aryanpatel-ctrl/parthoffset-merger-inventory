import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import * as QRCode from 'qrcode';
import { DomainError } from '../../core/domain-error';
import { can, Principal } from '../../core/authz/authz';
import { DocumentService } from '../../core/documents/documents.service';
import type { Ctx } from '../../db/db.service';
import { documents, items, machines, tools, workOrderReceipts } from '../../db/schema';
import { conditionLabel } from '../masters/domain/tool-cycle';
import { FG_RECEIPT, WORK_ORDER } from './manufacturing-types';
import { ShopFloorService } from './shop-floor.service';

/** The rights that read a master found by its code (as its page asks) */
export const SCAN_TOOL_RIGHT = 'machine_read';
export const SCAN_ITEM_RIGHT = 'stock_read';

/** A stock ledger's own posting has no page: a scan never answers with it */
const NO_PAGE = new Set(['MATDOC']);

export type ScanMatch = {
  kind: 'document' | 'operation' | 'tool' | 'item' | 'machine';
  id: string;
  code: string;
  /** What it is, in words: "Work Order WO-2026-0128", "Offset die PS-2026-3312" */
  label: string;
  /** Its name or what it makes (a product, an item's name) */
  name: string | null;
  /** Where it stands, in words */
  status: string | null;
  docType?: string;
  itemType?: string;
  woId?: string;
  seq?: number;
  /** A work order's operations with where each stands, so the right one is opened in one more tap */
  operations?: { seq: number; label: string; state: string; machine: string | null }[];
};

/** What a scanner sent, cleaned: no spaces around it, no line end; a QR that holds one of our page addresses gives its last part */
export function scannedCode(given: unknown): string {
  const text = typeof given === 'string' ? given.trim() : '';
  if (!text) throw new DomainError('Scan a code or type a number', 400);
  if (text.length > 120) throw new DomainError('That is not one of our codes: it is too long', 400);
  return text;
}

/** "WO-2026-0128/3": a work order's operation 3. Anything else: null */
export function operationCode(code: string): { number: string; seq: number } | null {
  const m = /^(.+?)\s*\/\s*(\d{1,3})$/.exec(code);
  return m ? { number: m[1], seq: Number(m[2]) } : null;
}

/** The code printed for a work order's operation */
export const operationLabelCode = (woNumber: string, seq: number): string => `${woNumber}/${seq}`;

/**
 * Barcode scanning (the architecture flow: scanner lookups for material issue, WIP movement, QC and dispatch). One
 * light read: a scanned or typed code answers with what it is and where it stands, and the screen opens its page. A
 * code is a document's number (any type), a work order's operation ("WO-2026-0128/3"), a tool's code, an item's code or
 * a machine's code. Only what the user may read is answered; nothing is written by a scan
 */
@Injectable()
export class ScanService {
  constructor(private readonly docs: DocumentService, private readonly floor: ShopFloorService) {}

  async resolve(ctx: Ctx, who: Pick<Principal, 'grants'>, given: unknown): Promise<{ code: string; matches: ScanMatch[] }> {
    const code = scannedCode(given);
    const matches: ScanMatch[] = [];
    matches.push(...await this.documentsOf(ctx, who, code));
    // An operation's code, when no document has that very number (an old number may hold a slash)
    const op = operationCode(code);
    if (op && !matches.length) matches.push(...await this.operationOf(ctx, who, op.number, op.seq));
    matches.push(...await this.mastersOf(ctx, who, code));
    if (!matches.length) throw new DomainError(`Nothing found for ${code}`, 404);
    return { code, matches };
  }

  private async readable(ctx: Ctx, who: Pick<Principal, 'grants'>, number: string, docType?: string) {
    const rows = await ctx.tx.select().from(documents)
      .where(sql`lower(${documents.number}) = lower(${number}) ${docType ? sql`and ${documents.docType} = ${docType}` : sql``}`).limit(10);
    const out = [];
    for (const d of rows) if (!NO_PAGE.has(d.docType) && await this.docs.canRead(ctx, who, d)) out.push(d);
    return out;
  }

  private async documentsOf(ctx: Ctx, who: Pick<Principal, 'grants'>, code: string): Promise<ScanMatch[]> {
    const out: ScanMatch[] = [];
    for (const d of await this.readable(ctx, who, code)) {
      const match: ScanMatch = { kind: 'document', id: d.id, code: d.number ?? code, docType: d.docType, label: this.docs.labelOf(d.docType, d.number), name: null, status: d.status };
      if (d.docType === WORK_ORDER) {
        const board = await this.floor.board(ctx, d.id);
        match.name = board.wo.productName ?? null;
        match.operations = board.cards.map((c) => ({ seq: c.seq, label: c.label, state: c.state, machine: c.machine ?? null }));
      }
      // A finished goods receipt has no page of its own: it is read on its Work Order
      if (d.docType === FG_RECEIPT) {
        const [r] = await ctx.tx.select({ woId: workOrderReceipts.woId }).from(workOrderReceipts).where(eq(workOrderReceipts.id, d.id)).limit(1);
        if (r) match.woId = r.woId;
      }
      out.push(match);
    }
    return out;
  }

  private async operationOf(ctx: Ctx, who: Pick<Principal, 'grants'>, number: string, seq: number): Promise<ScanMatch[]> {
    const out: ScanMatch[] = [];
    for (const d of await this.readable(ctx, who, number, WORK_ORDER)) {
      const board = await this.floor.board(ctx, d.id);
      const card = board.cards.find((c) => c.seq === seq);
      if (!card) throw new DomainError(`${this.docs.labelOf(d.docType, d.number)} has no operation ${seq}`, 404);
      out.push({
        kind: 'operation', id: `${d.id}|${seq}`, woId: d.id, seq, code: operationLabelCode(d.number ?? number, seq), docType: d.docType,
        label: `${d.number} · ${seq} ${card.label}`, name: board.wo.productName ?? null, status: card.state,
      });
    }
    return out;
  }

  private async mastersOf(ctx: Ctx, who: Pick<Principal, 'grants'>, code: string): Promise<ScanMatch[]> {
    const out: ScanMatch[] = [];
    if (can(who, SCAN_TOOL_RIGHT)) {
      const found = await ctx.tx.select({ id: tools.id, code: tools.code, name: tools.name, kind: tools.kind, condition: tools.condition, location: tools.location, issuedTo: tools.issuedTo })
        .from(tools).where(sql`lower(${tools.code}) = lower(${code})`).limit(5);
      for (const t of found) {
        const where = t.issuedTo ? `: ${t.issuedTo}` : t.location ? ` · ${t.location}` : '';
        out.push({ kind: 'tool', id: t.id, code: t.code, label: `${toolWord(t.kind)} ${t.code}`, name: t.name, status: `${conditionLabel(t.condition)}${where}` });
      }
      const found2 = await ctx.tx.select({ id: machines.id, code: machines.code, name: machines.name }).from(machines).where(sql`lower(${machines.code}) = lower(${code})`).limit(5);
      for (const m of found2) out.push({ kind: 'machine', id: m.id, code: m.code, label: `Machine ${m.code}`, name: m.name, status: null });
    }
    if (can(who, SCAN_ITEM_RIGHT)) {
      const found = await ctx.tx.select({ id: items.id, code: items.code, name: items.name, itemType: items.itemType, stockUom: items.stockUom })
        .from(items).where(sql`lower(${items.code}) = lower(${code})`).limit(5);
      for (const i of found) out.push({ kind: 'item', id: i.id, code: i.code, label: `Item ${i.code}`, name: i.name, status: null, itemType: i.itemType });
    }
    return out;
  }

  /**
   * The QR pictures of codes to print on a label or a job ticket (a QR reads from a phone camera and a 2D scanner; the
   * code is printed in words under it for a typed lookup): code → a PNG data address
   */
  async pictures(given: unknown): Promise<Record<string, string>> {
    const codes = Array.isArray(given) ? [...new Set(given.map((c) => (typeof c === 'string' ? c.trim() : '')).filter(Boolean))] : [];
    if (!codes.length) throw new DomainError('No code to print', 400);
    if (codes.length > 80) throw new DomainError('At most 80 codes at a time', 400);
    const out: Record<string, string> = {};
    for (const code of codes) out[scannedCode(code)] = await QRCode.toDataURL(code, { margin: 1, width: 220, errorCorrectionLevel: 'M' });
    return out;
  }
}

/** A tool's kind in words: offset_die → Offset die */
const toolWord = (kind: string): string => { const words = kind.replace(/_/g, ' '); return words.charAt(0).toUpperCase() + words.slice(1); };
