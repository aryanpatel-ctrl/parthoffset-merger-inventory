import { describe, expect, it } from 'vitest';
import { itemUoms, suppliers } from '../../src/db/schema';
import { Move } from '../../src/data-move/context';
import { Doc, Plan, Source } from '../../src/data-move/core';
import { itemsStep, madePapersPlan, suppliersStep } from '../../src/data-move/steps/items-suppliers';
import { paperSheetsPerKg } from '../../src/modules/masters/domain/item-types';
import { TEST_CONFIG } from './config';

/** Masters the UAT copy showed wrong (2026-11-04): the rows a step writes, from documents held in memory */
const TARGET = { tenantId: '11111111-1111-1111-1111-111111111111', companyId: null, plantId: null };
const moveOf = (collections: Record<string, Doc[]>) => new Move(new Source('x', new Map(Object.entries(collections))), TEST_CONFIG, TARGET);
const rowsOf = (plan: Plan | null, table: unknown) => (plan?.ops ?? []).flatMap((op) => (op.kind === 'insert' && op.table === table ? op.rows : []));
const unitsOf = (plan: Plan | null, itemId: string) => Object.fromEntries(rowsOf(plan, itemUoms).filter((r) => r.itemId === itemId).map((r) => [r.uom, Number(r.factor)]));

describe('data move: a paper gets the purchase units the paper master gives a new paper', () => {
  const sized = { _id: '6ae33a168421af3055df5a01', quality: 'WFBB', gsm: 300, sizeWidth: 23, sizeLength: 18, stockUom: 'Sheets', status: 1 };
  const unsized = { _id: '6ae33a168421af3055df5a02', quality: 'Maplitho', gsm: 58, stockUom: 'Sheets', status: 1 };
  const reamOf = { _id: '6ae33a168421af3055df5a03', quality: 'FBB', gsm: 350, sizeWidth: 25, sizeLength: 20, stockUom: 'Sheets', status: 1, purchaseUoms: [{ uom: 'Ream', conversionFactor: 250 }] };

  it('the Ream (500 sheets) and, when its size is known, the Kg by the formula; a unit the old master gave keeps its factor', () => {
    const m = moveOf({ paper: [sized, unsized, reamOf] });
    const plan = itemsStep.plan(m) as Plan;
    expect(m.problems.stops).toEqual([]);
    expect(unitsOf(plan, m.id('paper', sized._id))).toEqual({ Ream: 500, Kg: paperSheetsPerKg(300, 23, 18) });
    expect(unitsOf(plan, m.id('paper', unsized._id))).toEqual({ Ream: 500 });
    expect(unitsOf(plan, m.id('paper', reamOf._id))).toEqual({ Ream: 250, Kg: paperSheetsPerKg(350, 25, 20) });
  });

  it('a paper made from the Job Sheets\' words gets them too', () => {
    const m = moveOf({});
    m.madePapers.set('wfbb|300|23x18', { id: '22222222-2222-4222-8222-222222222222', name: 'WFBB - 300 GSM', attributes: { quality: 'WFBB', gsm: 300, widthIn: 23, lengthIn: 18 }, usedBy: [] });
    m.madePapers.set('maplitho|58', { id: '33333333-3333-4333-8333-333333333333', name: 'Maplitho - 58 GSM', attributes: { quality: 'Maplitho', gsm: 58 }, usedBy: [] });
    const plan = madePapersPlan(m);
    expect(unitsOf(plan, '22222222-2222-4222-8222-222222222222')).toEqual({ Ream: 500, Kg: paperSheetsPerKg(300, 23, 18) });
    expect(unitsOf(plan, '33333333-3333-4333-8333-333333333333')).toEqual({ Ream: 500 });
  });
});

describe('data move: vendors that are one business', () => {
  it('two vendors with one GSTIN become one supplier with the tooling role once', () => {
    const vendor = (id: string, code: string) => ({ _id: id, vendorCode: code, vendorName: `Shree Dies ${code}`, gstRegistrationType: 'registered', gstNo: '24AAACP7391R1ZQ', state: 'Gujarat', status: 1 });
    const m = moveOf({ vendors: [vendor('6ae33a168421af3055df5b01', 'PARV0001'), vendor('6ae33a168421af3055df5b02', 'PARV0002')] });
    const plan = suppliersStep.plan(m) as Plan;
    const rows = rowsOf(plan, suppliers);
    expect(rows).toHaveLength(1);
    expect(rows[0].roles).toEqual(['tooling']);
  });
});

describe('data move: an MR none of whose lines can be moved', () => {
  it('is not moved (no empty MR under review), and is listed as not moved', async () => {
    const { inventorySteps } = await import('../../src/data-move/steps/inventory');
    const mrStep = inventorySteps[0];
    const mr = { _id: '6ae33a168421af3055df5c01', requisitionNo: 'MR-2026-0006', mrStatus: 'under_review', urgencyLevel: 'normal', items: [{ _id: '6ae33a168421af3055df5c02', itemType: 'paper', itemName: 'FBB', quantity: 100, unit: 'Sheets' }] };
    const m = moveOf({ materialrequisitions: [mr] });
    const plan = mrStep.plan(m) as Plan;
    const { materialRequisitions, mrLines } = await import('../../src/db/schema');
    expect(rowsOf(plan, materialRequisitions)).toEqual([]);
    expect(rowsOf(plan, mrLines)).toEqual([]);
    expect(m.isSkipped('materialrequisitions', mr._id)).toBe(true);
    expect(m.problems.notes).toContain('Not moved: MR MR-2026-0006 (6ae33a168421af3055df5c01): none of its 1 line(s) could be moved');
  });
});
