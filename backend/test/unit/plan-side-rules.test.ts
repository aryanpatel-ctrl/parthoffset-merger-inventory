/**
 * Production planning Phase 3 (owner 2026-12-01; ERPNext: Production Plan): the Job Sheet's plan status rolled up in
 * ERPNext's words, its row quantities, progress, the Production Plan Summary lines and Download Required Materials, each
 * with ERPNext's bugs left out (pending 0 for rows with no Work Order, mixed units, double warehouse lines)
 */
import { describe, expect, test } from 'vitest';
import { percentProduced, planStatusAsked, planStatusOf, PLAN_INDICATORS, progressTitle, rowQuantities, summaryLines } from '../../src/modules/production/domain/plan-status';
import { MaterialFigures, requiredMaterialsCsv, requiredQtyOf } from '../../src/modules/manufacturing/domain/required-materials';

describe('the Job Sheet as a Production Plan', () => {
  test('status: Draft → Submitted (Not Started) → Material Requested → In Process → Completed; Closed and Cancelled end it', () => {
    const at = (sheetStatus: string, cardStatus: string | null, materialRequested = false, produced = 0) => planStatusOf({ sheetStatus, cardStatus, materialRequested, produced });
    expect(at('pending', null)).toBe('Draft');
    expect(at('complete', null)).toBe('Submitted');
    expect(PLAN_INDICATORS.Submitted).toEqual({ label: 'Not Started', color: 'orange' });
    expect(at('complete', 'open', true)).toBe('Material Requested');
    // ERPNext kept "Material Requested" only while no Work Order ran: here the furthest stage reached wins
    expect(at('complete', 'in_process', true)).toBe('In Process');
    expect(at('complete', 'open', false, 10)).toBe('In Process');
    expect(at('complete', 'completed', true, 100)).toBe('Completed');
    expect(at('complete', 'closed', true, 50)).toBe('Closed');
    expect(at('cancelled', 'in_process')).toBe('Cancelled');
    expect(planStatusAsked('not started')).toBe('Submitted');
    expect(planStatusAsked('in_process')).toBe('In Process');
    expect(planStatusAsked('nonsense')).toBeNull();
  });

  test('row quantities, progress and its title', () => {
    expect(rowQuantities(4000, 4000, 1500)).toEqual({ plannedQty: 4000, orderedQty: 4000, producedQty: 1500, pendingQty: 2500 });
    expect(rowQuantities(100, 0, 120).pendingQty).toBe(0);
    expect(percentProduced(4000, 1500)).toBe(37.5);
    expect(percentProduced(0, 10)).toBe(0);
    expect(percentProduced(100, 150)).toBe(100);
    expect(progressTitle([{ item: 'Soap Box', produced: 1500 }, { item: 'Tray', produced: 0 }])).toBe('Item Soap Box: 1500 qty produced.');
  });

  test('Production Plan Summary: each document then the total; nothing made yet shows the whole qty pending (ERPNext showed 0)', () => {
    expect(summaryLines(4000, [])).toEqual({ lines: [], total: { orderQty: 4000, producedQty: 0, pendingQty: 4000 } });
    const { lines, total } = summaryLines(4000, [{ documentType: 'Job Card', documentName: 'JS-1', produced: 3000 }, { documentType: 'Job Card', documentName: 'JS-2', produced: 500 }]);
    expect(lines.map((l) => [l.documentName, l.orderQty, l.producedQty, l.pendingQty])).toEqual([['JS-1', 4000, 3000, 1000], ['JS-2', 1000, 500, 500]]);
    expect(total).toEqual({ orderQty: 4000, producedQty: 3500, pendingQty: 500 });
  });

  test('Download Required Materials: ERPNext\'s required qty with its two options; one line per item, all in its stock unit, a comma or formula kept as text', () => {
    const f: MaterialFigures = { itemCode: 'P1', itemName: 'Ultima 350, JK', description: '=SUM(A1)', stockUom: 'Sheets', warehouses: ['Main Store', 'Rack A'], reqdQty: 1190, actualQty: 300, orderedQty: 500, requestedQty: 100, reservedQty: 200, safetyStock: 50 };
    // projected 300 + 500 + 100 − 200 = 700
    expect(requiredQtyOf(f, { considerProjected: true, includeSafetyStock: false })).toBe(490);
    expect(requiredQtyOf(f, { considerProjected: true, includeSafetyStock: true })).toBe(540);
    expect(requiredQtyOf(f, { considerProjected: false, includeSafetyStock: false })).toBe(1190);
    // Projected below 0 counts as 0
    expect(requiredQtyOf({ ...f, actualQty: 0, orderedQty: 0, requestedQty: 0, reservedQty: 500 }, { considerProjected: true, includeSafetyStock: false })).toBe(1190);
    const csv = requiredMaterialsCsv([f], { considerProjected: true, includeSafetyStock: false }).split('\r\n');
    expect(csv[0]).toBe('Item Code,Item Name,Description,Stock UOM,Warehouse,Reqd Qty,Projected Qty,Available Qty In Hand,Ordered Qty,Reserved Qty for Production,Safety Stock,Required Qty');
    expect(csv[1]).toBe('P1,"Ultima 350, JK",\'=SUM(A1),Sheets,Main Store; Rack A,1190,700,300,500,200,50,490');
    expect(csv.length).toBe(3);
  });
});
