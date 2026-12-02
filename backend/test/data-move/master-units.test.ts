import { describe, expect, it } from 'vitest';
import { items, itemUoms, masterCodeCounters, materialRequisitions, mrLines, roles, suppliers } from '../../src/db/schema';
import { Move } from '../../src/data-move/context';
import { Doc, Plan, Source } from '../../src/data-move/core';
import { unitRightsOf } from '../../src/data-move/rights';
import { itemsStep, madePapersPlan, suppliersStep, unitName } from '../../src/data-move/steps/items-suppliers';
import { peopleStep } from '../../src/data-move/steps/org-people';
import { inventorySteps } from '../../src/data-move/steps/inventory';
import { paperSheetsPerKg } from '../../src/modules/masters/domain/item-types';
import { TEST_CONFIG } from './config';

/** Masters the UAT copy showed wrong (2026-11-04): the rows a step writes, from documents held in memory */
const TARGET = { tenantId: '11111111-1111-1111-1111-111111111111', companyId: null, plantId: null };
const moveOf = (collections: Record<string, Doc[]>) => new Move(new Source('x', new Map(Object.entries(collections))), TEST_CONFIG, TARGET);
const rowsOf = (plan: Plan | null, table: unknown) => (plan?.ops ?? []).flatMap((op) => (op.kind === 'insert' && op.table === table ? op.rows : []));
const unitsOf = (plan: Plan | null, itemId: string) => Object.fromEntries(rowsOf(plan, itemUoms).filter((r) => r.itemId === itemId).map((r) => [r.uom, Number(r.factor)]));

describe('data move: paper templates and variants (rule items.variants; ERPNext has_variants / variant_of)', () => {
  it('one template per quality × GSM × mill in the spelling most papers use, written before its papers; each paper its variant, active while one is', () => {
    const paper = (id: string, quality: string, gsm: number, mill: string | null, w: number, l: number, status = 1) => ({ _id: id, quality, gsm, ...(mill ? { mill } : {}), sizeWidth: w, sizeLength: l, stockUom: 'Sheets', status });
    const m = moveOf({ paper: [
      paper('6ae33a168421af3055df5b01', 'Art Card', 300, 'ITC', 23, 36), paper('6ae33a168421af3055df5b02', 'ART  CARD', 300, 'itc', 25, 36),
      paper('6ae33a168421af3055df5b03', 'Art Card', 300, 'ITC', 20, 30, 0), paper('6ae33a168421af3055df5b04', 'FBB', 350, null, 20, 30, 0),
    ] });
    const plan = itemsStep.plan(m) as Plan;
    expect(m.problems.stops).toEqual([]);
    const rows = rowsOf(plan, items);
    const templates = rows.filter((r) => r.hasVariants);
    expect(templates.map((t) => [t.code, t.name, t.status])).toEqual([['TPL00001', 'Art Card - 300 GSM - ITC', 1], ['TPL00002', 'FBB - 350 GSM', 0]]);
    // Written before their papers (variant_of is a key)
    expect(rows.findIndex((r) => r.hasVariants)).toBe(0);
    expect(Math.max(...rows.map((r, i) => (r.hasVariants ? i : -1)))).toBeLessThan(rows.findIndex((r) => !r.hasVariants));
    const second = rows.find((r) => r.id === m.id('paper', '6ae33a168421af3055df5b02'));
    expect(second).toMatchObject({ variantOf: templates[0].id, name: 'Art Card - 300 GSM - ITC', attributes: { quality: 'Art Card', gsm: 300, mill: 'ITC', widthIn: 25, lengthIn: 36 } });
    expect(rows.filter((r) => !r.hasVariants).every((r) => r.variantOf)).toBe(true);
    expect(rowsOf(plan, masterCodeCounters).find((r) => r.kind === 'item.template')).toMatchObject({ nextValue: 3 });
  });
});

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
  it('is not moved (no empty MR under review), and is listed as not moved', () => {
    const mrStep = inventorySteps[0];
    const mr = { _id: '6ae33a168421af3055df5c01', requisitionNo: 'MR-2026-0006', mrStatus: 'under_review', urgencyLevel: 'normal', items: [{ _id: '6ae33a168421af3055df5c02', itemType: 'paper', itemName: 'FBB', quantity: 100, unit: 'Sheets' }] };
    const m = moveOf({ materialrequisitions: [mr] });
    const plan = mrStep.plan(m) as Plan;
    expect(rowsOf(plan, materialRequisitions)).toEqual([]);
    expect(rowsOf(plan, mrLines)).toEqual([]);
    expect(m.isSkipped('materialrequisitions', mr._id)).toBe(true);
    expect(m.problems.notes).toContain('Not moved: MR MR-2026-0006 (6ae33a168421af3055df5c01): none of its 1 line(s) could be moved');
  });
});

describe('data move: units of measure (Master › Units)', () => {
  it('the current app\'s spellings are the starting units\' codes; the moved company has those units from the day it is made', () => {
    expect(['kgs', 'KG', 'Sheet', 'reams', 'nos', 'No', 'pieces', 'unit', 'Liter', 'gram', 'm', 'bags', ''].map(unitName))
      .toEqual(['Kg', 'Kg', 'Sheets', 'Ream', 'Nos', 'Nos', 'Pcs', 'Pcs', 'Ltr', 'g', 'Mtr', null, null]);
    // The units are the company's own (migration 0196's trigger), never written by the move
    const plan = itemsStep.plan(moveOf({ paper: [] })) as Plan;
    expect(plan.ops.some((op) => op.kind === 'run' && op.label === 'units of measure (Master › Units)')).toBe(false);
  });

  it('a moved role gets the units\' rights as it holds the item master\'s (migration 0191\'s rule)', () => {
    const role = (id: string, roleName: string, permissions: string[]) => ({ _id: id, roleName, permissions, status: 1 });
    const m = moveOf({ roles: [
      role('6ae33a168421af3055df5d01', 'Store', ['paper_read', 'paper_create', 'paper_update']),
      role('6ae33a168421af3055df5d02', 'Viewer', ['paper_read']),
      role('6ae33a168421af3055df5d03', 'Sales', ['client_read']),
    ] });
    const plan = peopleStep.plan(m) as Plan;
    const rights = (name: string) => (rowsOf(plan, roles).find((r) => r.name === name)?.permissions as string[]).filter((p) => p.startsWith('unit_') || p.startsWith('item_'));
    expect(rights('Store')).toEqual(expect.arrayContaining(['item_read', 'item_create', 'item_update', 'unit_read', 'unit_create', 'unit_update']));
    expect(rights('Viewer').filter((p) => p.startsWith('unit_'))).toEqual(['unit_read']);
    expect(rights('Sales').filter((p) => p.startsWith('unit_'))).toEqual([]);
    expect(unitRightsOf(['item_update', 'item_pick'])).toEqual(['unit_update']);
  });
});
