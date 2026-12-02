/**
 * Download Required Materials (ERPNext: Production Plan › Preview Required Materials, download_raw_materials, spec A
 * 6.12), with ERPNext's bug B7 left out: one line per material, every figure in the item's stock unit, the stock of the
 * chosen warehouses counted once, and every line with all its columns (ERPNext shifted its extra warehouse lines one
 * column and added a stock-unit transfer to a purchase-unit quantity). "Planned Qty", which ERPNext never filled, is
 * not a column: a raw material is never made here.
 */

export interface MaterialFigures {
  itemCode: string; itemName: string; description: string | null; stockUom: string;
  /** The warehouses whose stock is counted (their names) */
  warehouses: string[];
  /** What the job needs, in the stock unit */
  reqdQty: number;
  /** Usable stock in those warehouses */
  actualQty: number;
  /** Open purchase orders still to come */
  orderedQty: number;
  /** In RFQs and still to buy on MRs (ERPNext: indented qty) */
  requestedQty: number;
  /** What other jobs still need of it (ERPNext: Reserved Qty for Production); this job's own MR is left out */
  reservedQty: number;
  safetyStock: number;
}

export interface RequiredOptions {
  /** ERPNext's "Consider Projected Qty in Calculation (RM)" (default on) */
  considerProjected: boolean;
  /** ERPNext's "Include Safety Stock in Required Qty Calculation" (default off) */
  includeSafetyStock: boolean;
}

const q3 = (n: number) => Math.round(n * 1000) / 1000;

/** Projected = in hand + ordered + requested − reserved for production (ERPNext's Bin projected_qty, without this job) */
export const projectedOf = (f: MaterialFigures) => q3(f.actualQty + f.orderedQty + f.requestedQty - f.reservedQty);

/** ERPNext's _required_qty_for_mr: max(0, need − (max(0, projected) − safety)), each part only when its option is on */
export const requiredQtyOf = (f: MaterialFigures, o: RequiredOptions) => {
  const available = o.considerProjected ? Math.max(0, projectedOf(f)) : 0;
  const safety = o.includeSafetyStock ? f.safetyStock : 0;
  return q3(Math.max(0, f.reqdQty - (available - safety)));
};

export const REQUIRED_MATERIALS_HEADER = [
  'Item Code', 'Item Name', 'Description', 'Stock UOM', 'Warehouse', 'Reqd Qty', 'Projected Qty', 'Available Qty In Hand', 'Ordered Qty',
  'Reserved Qty for Production', 'Safety Stock', 'Required Qty',
] as const;

export const requiredMaterialRow = (f: MaterialFigures, o: RequiredOptions) => ({
  ...f, projectedQty: projectedOf(f), requiredQty: requiredQtyOf(f, o),
});

/** A CSV field: quoted when it holds a comma, a quote or a line break; a leading = + - @ is kept as text (no formula) */
const field = (v: string | number | null) => {
  if (v === null) return '';
  let t = String(v);
  if (typeof v === 'string' && /^[=+\-@]/.test(t)) t = `'${t}`;
  return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

export const requiredMaterialsCsv = (rows: MaterialFigures[], o: RequiredOptions) => [
  REQUIRED_MATERIALS_HEADER.join(','),
  ...rows.map((f) => {
    const r = requiredMaterialRow(f, o);
    return [r.itemCode, r.itemName, r.description, r.stockUom, r.warehouses.join('; '), q3(r.reqdQty), r.projectedQty, q3(r.actualQty), q3(r.orderedQty), q3(r.reservedQty), q3(r.safetyStock), r.requiredQty].map(field).join(',');
  }),
].join('\r\n') + '\r\n';
