import { Injectable } from '@nestjs/common';
import { SQL, sql } from 'drizzle-orm';
import { roundTo } from '../../common/numbers';
import { Ctx } from '../../db/db.service';
import { SOURCE_MR_LINE } from './stock-ledger.service';

export interface IssueDifference {
  mrId: string; mrNumber: string | null; lineId: string; lineNo: number; itemId: string; itemName: string; unit: string;
  /** The line's issued figure (mr_lines.issued_qty) */
  issuedQty: number;
  /** What the ledger issued on the line: its free-stock legs that name the line, out of the store less back into it */
  ledgerQty: number;
  difference: number;
}

/**
 * The daily reconcile's second check (ERPNext comparison 2026-12-01, item 3): an MR line's issued figure against the
 * ledger. Every movement that issues to an MR line or takes stock back on it names the line as its source
 * (stock_movements.source_line_id, type MR); the free-stock side of those movements (out of the store or the floor: an
 * issue, an issue into a job's work in process, material supplied to a job worker; back in: a return, a reversal) adds
 * up to what the line has issued. Only lines the ledger has such movements for are compared: movements posted before
 * source lines were kept (and not filled in by migration 0200) say nothing. `where`: a filter on the MR (alias r)
 */
const mrIssueDifferences = async (ctx: Ctx, where?: SQL): Promise<IssueDifference[]> => {
  const res = await ctx.tx.execute<{ mr_id: string; mr_number: string | null; line_id: string; line_no: number; item_id: string; item_name: string; unit: string; issued_qty: string; ledger_qty: string }>(sql`
    with m as (
      select source_line_id as line_id, -sum(quantity) as ledger_qty
      from stock_movements where source_doc_type = ${SOURCE_MR_LINE} and special_stock = '' group by source_line_id
    )
    select r.id as mr_id, d.number as mr_number, l.id as line_id, l.line_no, l.item_id, i.name as item_name, i.stock_uom as unit, l.issued_qty, m.ledger_qty
    from m join mr_lines l on l.id = m.line_id join material_requisitions r on r.id = l.mr_id join documents d on d.id = r.id join items i on i.id = l.item_id
    where l.issued_qty <> m.ledger_qty ${where ? sql`and ${where}` : sql``}
    order by d.number, l.line_no`);
  return res.rows.map((r) => ({
    mrId: r.mr_id, mrNumber: r.mr_number, lineId: r.line_id, lineNo: Number(r.line_no), itemId: r.item_id, itemName: r.item_name, unit: r.unit,
    issuedQty: Number(r.issued_qty), ledgerQty: Number(r.ledger_qty), difference: roundTo(Number(r.issued_qty) - Number(r.ledger_qty), 3),
  }));
};

/** The MR lines whose issued figure differs from the ledger, offered to the scheduler's daily check and the ledger check report */
@Injectable()
export class IssueCheckService {
  /** `where`: a filter on the MR (alias r) */
  mrIssueDifferences(ctx: Ctx, where?: SQL): Promise<IssueDifference[]> {
    return mrIssueDifferences(ctx, where);
  }
}
