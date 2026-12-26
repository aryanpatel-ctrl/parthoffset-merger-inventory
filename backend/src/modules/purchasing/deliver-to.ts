import { sql } from 'drizzle-orm';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { unitsOf } from '../masters/unit-views';
import { vendorStockKindOf } from '../process-steps/domain/process-step-rules';
import type { VendorStockHooks } from '../stock/vendor-stock-hooks';

/** Where a PO's goods go when not to our store: a tooling vendor, and which count of ours there they add to */
export interface DeliverToInput { deliverToSupplierId?: unknown; deliverToKind?: unknown }

/**
 * A PO delivered straight to a tooling vendor (owner 2026-12-26: the supplier takes our blank plates to the plate
 * vendor), checked: an active tooling vendor, goods counted in whole pieces, none of them bought for a job (a job's
 * material comes to our store). No vendor: our own plant, as every PO
 */
export const deliverToChecked = async (ctx: Ctx, vendorStock: VendorStockHooks, input: DeliverToInput, lines: { itemId: string; mrLineId: string | null }[], current?: string | null) => {
  if (!input.deliverToSupplierId) return { deliverToSupplierId: null, deliverToKind: null };
  const vendor = await vendorStock.vendor(ctx, input.deliverToSupplierId, current);
  const kind = vendorStockKindOf(input.deliverToKind);
  const units = await unitsOf(ctx);
  const goods = (await ctx.tx.execute<{ name: string; uom: string }>(sql`select name, stock_uom as uom from items where id in ${lines.map((l) => l.itemId)}`)).rows;
  const loose = goods.find((g) => units.decimals(g.uom) !== 0);
  if (loose) throw new DomainError(`"${loose.name}" is stocked in ${loose.uom}: only goods counted in whole pieces are delivered to ${vendor.name}`, 422);
  const mrLineIds = lines.map((l) => l.mrLineId).filter((v): v is string => !!v);
  const forJob = mrLineIds.length ? (await ctx.tx.execute<{ name: string }>(sql`
    select i.name from mr_lines l join material_requisitions m on m.id = l.mr_id join items i on i.id = l.item_id
    where l.id in ${mrLineIds} and (m.job_doc_id is not null or exists (select 1 from mr_line_pegs p where p.supply_line_id = l.id)) limit 1`)).rows : [];
  if (forJob.length) throw new DomainError(`"${forJob[0].name}" is bought for a job: it comes to our store, not to ${vendor.name}`, 422);
  return { deliverToSupplierId: vendor.id, deliverToKind: kind as string };
};
