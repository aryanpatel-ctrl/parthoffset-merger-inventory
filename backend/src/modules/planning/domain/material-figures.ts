/**
 * A job's raw-material figures (BUILD-PLAN Phase 4; ERPNext: the Production Plan's Material Request Plan Item and its
 * options, A-production-plan 6.6.4; no database). Per material:
 *   Reqd Qty       what the job needs (ERPNext: Reqd Qty (BOM); here the job's MR lines: no BOM)
 *   Projected Qty  what the rest of the company will have (the job's own MRs left out, so its holds are not counted twice)
 *   Required Qty   Consider Projected Qty (on): max(0, Reqd − (max(0, Projected) − Safety)); off: Reqd (+ Safety when included)
 *                  Consider Minimum Order Qty (on): a Required Qty above 0 and below the MOQ is raised to it
 * The MR still asks the full need: Required Qty only guides the Review's Buy.
 */
export interface NetOptions { considerProjectedQty: boolean; includeSafetyStock: boolean; considerMoq: boolean }

const round3 = (n: number) => Math.round(n * 1000) / 1000;

export const netRequiredQty = (f: { reqdQty: number; projectedQty: number; safetyStock: number; moq: number }, o: NetOptions): number => {
  const safety = o.includeSafetyStock ? f.safetyStock : 0;
  const projected = o.considerProjectedQty ? Math.max(0, f.projectedQty) : 0;
  let required = round3(Math.max(0, f.reqdQty - (projected - safety)));
  if (o.considerMoq && f.moq > 0 && required > 0 && required < f.moq) required = f.moq;
  return required;
};

/**
 * ERPNext's Production Planning Report "Allotted Qty", in the report's order: what the job holds, then free stock given to
 * the jobs in that order (each never more than it still needs); returns what free stock is left
 */
export const allot = (need: number, held: number, freeLeft: number): { allotted: number; freeLeft: number } => {
  const fromFree = round3(Math.max(0, Math.min(freeLeft, need - held)));
  return { allotted: round3(Math.min(need, held) + fromFree), freeLeft: round3(freeLeft - fromFree) };
};
