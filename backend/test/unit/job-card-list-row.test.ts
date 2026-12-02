/**
 * The Job Card list row (oldJobCardRow, audit JOBCARD-PLANNING-11): pure, no database. A list page reads its cards'
 * heads and rows at once (JobCardService.getMany), so the row is the card's page (oldJobCard) without the SOBs' process,
 * the colours together and the increases; every field the lists read is the page's own.
 */
import { describe, expect, test } from 'vitest';
import { oldJobCard, oldJobCardRow, PlatformCard } from '../../src/compat/orders/production/production-shapes';
import type { OrderNames, PaperFacts } from '../../src/compat/orders/production/production-lookups';

const U = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
const side = { colors: { c: true, m: true, y: false, k: true, pantone: false }, pantoneInkIds: [], coatingIds: [U(40)], laminationIds: [], foils: false, foilsDetails: [], spotUv: false };

const card: PlatformCard = {
  id: U(1), number: 'JC-1', status: 'open', companyId: U(2), plantId: U(3), sheetId: U(4), sheetNumber: 'JS-1', sheetRevision: 1, typedNumber: false,
  paperItemId: U(5), paperName: 'Art Card 300', jobSize: null, machineId: U(6), machineName: 'Press 1', sheetQuantity: 1000, wastage: 50, paperCut: 2, paperSheets: 525,
  rows: [
    { artworkId: U(10), artworkNumber: 'A-1', sobId: U(11), sobNumber: 'SOB-1', orderId: U(12), orderNumber: 'OR-1', clientName: 'Acme', productName: 'Box', ups: 4, orderQuantity: 4000, productionQty: 4000, batches: [] },
    { artworkId: U(20), artworkNumber: 'A-2', sobId: U(21), sobNumber: 'SOB-2', orderId: U(22), orderNumber: 'OR-2', clientName: 'Acme', productName: 'Lid', ups: 2, orderQuantity: 2000, productionQty: 2000,
      batches: [{ batchId: U(23), name: 'B1', orderQuantity: 2000, ups: 2, productionQty: 2000 }] },
  ],
  process: {
    sobs: [
      { sobId: U(11), sobNumber: 'SOB-1', processSide: 'front', boxStyle: 'Tuck', sizeInMm: '10x10x10', front: side as never, back: side as never, finishing: { dieCut: true } },
      { sobId: U(21), sobNumber: 'SOB-2', processSide: 'front', boxStyle: null, sizeInMm: null, front: side as never, back: side as never, finishing: {} },
    ],
    colours: { c: true, m: true, y: false, k: true, pantoneInkIds: [] },
  },
  notes: null, completedAt: null, cancelReason: null, createdBy: null, createdAt: new Date('2026-11-01T05:00:00Z'), updatedAt: new Date('2026-11-02T05:00:00Z'),
  increases: [{ id: U(30) }],
};
const orders = new Map<string, OrderNames>([
  [U(12), { categoryId: U(50), categoryName: 'Mono Carton', paperTypeId: U(51), paperTypeName: 'FBB', poNo: 'PO-1', gsm: 300, artworkKind: 'repeat' }],
  [U(22), { categoryId: U(50), categoryName: 'Mono Carton', paperTypeId: U(52), paperTypeName: 'SBS', poNo: 'PO-2', gsm: 300, artworkKind: 'new' }],
]);
const paper: PaperFacts = { id: U(5), code: 'PAP1', name: 'Art Card 300', quality: 'Art Card', gsm: 300, mill: 'ITC', widthIn: 23, lengthIn: 36 };
const material = { mrs: [{ id: U(60), number: 'MR-1', status: 'cancelled', mrType: 'job' }, { id: U(61), number: 'MR-2', status: 'approved', mrType: 'job' }], demandStatus: 'approved' };

describe('the Job Card list row', () => {
  const page = oldJobCard(card, { orders, paper, ...material, options: new Map([[U(40), 'Gloss UV']]) });
  const row = oldJobCardRow(card, { orders, paper, ...material });

  test('every field but the SOBs\' process, the colours together and the increases is the page\'s own', () => {
    const { printingFrontSide: _f, printingBackSide: _b, increases: _i, artWorkDetails: pageDetails, jobCardNo: pageSheet, ...pageRest } = page;
    const { artWorkDetails: rowDetails, jobCardNo: rowSheet, ...rowRest } = row;
    expect(rowRest).toEqual(pageRest);
    // Each artwork row: the page's, without what its SOB's process adds
    expect(rowDetails).toEqual(pageDetails.map((d) => Object.fromEntries(Object.keys(rowDetails[0]).map((k) => [k, (d as Record<string, unknown>)[k]]))));
    expect({ ...rowSheet, artWorkDetails: undefined }).toEqual({ ...pageSheet, artWorkDetails: undefined });
  });

  test('what the lists read: number, SOBs, job type, category, paper types, status and its live MR', () => {
    expect(row.jobCardNo.jobCardNo).toBe('JC-1');
    expect(row.artWorkDetails.map((d) => [d.sobNo, d.artWork, d.paper])).toEqual([['SOB-1', 'repeat', 'FBB'], ['SOB-2', 'new', 'SBS']]);
    expect(row.category?.name).toBe('Mono Carton');
    expect(row.paperTypes.map((p) => p.name)).toEqual(['FBB', 'SBS']);
    expect([row.jobCardStatus, row.status, row.mrCreated, row.materialRequisitionId, row.demandStatus]).toEqual(['open', 1, true, U(61), 'approved']);
    expect(row).not.toHaveProperty('printingFrontSide');
    expect(row).not.toHaveProperty('increases');
  });

  test('the page still has each row\'s SOB process', () => {
    expect(page.artWorkDetails[0]).toMatchObject({ sobNo: 'SOB-1', dieCut: 'yes', boxStyle: 'Tuck', frontCoating: [U(40)] });
    expect(page.printingFrontSide.colors).toMatchObject({ c: true, m: true, k: true });
    expect(page.increases).toEqual([{ id: U(30) }]);
  });
});
