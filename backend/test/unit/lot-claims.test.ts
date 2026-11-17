import { describe, expect, test } from 'vitest';
import { claimOrderOf, inReceiptOrder, placeHolds } from '../../src/modules/stock/domain/lot-claims';

const lot = (batch: string, quantity: number, storageLocationId = 'S1') => ({ storageLocationId, locationName: storageLocationId, batch, quantity });

describe('a job\'s own lots (owner 2026-11-17)', () => {
  test('an issue takes its own lots first (in receipt order), then the free ones in the order given, another job\'s last', () => {
    const lots = [lot('OLD', 5), lot('THEIRS', 5), lot('MINE-2', 5), lot('FREE', 5), lot('MINE-1', 5, 'S2'), lot('MINE-1', 5, 'S1')];
    const order = claimOrderOf(lots, { mine: ['MINE-1', 'MINE-2'], others: new Map([['THEIRS', 'MR-9']]) });
    expect(order.map((l) => `${l.batch}@${l.storageLocationId}`)).toEqual(['MINE-1@S2', 'MINE-1@S1', 'MINE-2@S1', 'OLD@S1', 'FREE@S1', 'THEIRS@S1']);
    // No claims: the order given
    expect(claimOrderOf(lots, { mine: [], others: new Map() })).toEqual(lots);
  });

  test('the batches received for a line in the order they came, each once', () => {
    expect(inReceiptOrder([
      { batch: 'B', receivedOn: '2026-11-02', grnNumber: 'GRN-2026-0002', quantity: 1 },
      { batch: 'A', receivedOn: '2026-11-01', grnNumber: 'GRN-2026-0001', quantity: 2 },
      { batch: 'A', receivedOn: '2026-11-03', grnNumber: 'GRN-2026-0003', quantity: 3 },
    ]).map((l) => [l.batch, l.quantity])).toEqual([['A', 5], ['B', 1]]);
  });

  test('held in: own goods from own lots first (as allocate gives them), then each hold in queue order from what it would be issued', () => {
    const lots = [lot('FREE-OLD', 30), lot('B-OWN', 40), lot('A-OWN', 20), lot('FREE-NEW', 50)];
    const placed = placeHolds(lots, [
      // A first in the queue: its own 20, then 30 more
      { lineId: 'a', number: 'MR-A', reserved: 50, quantity: 50, own: 20, ownBatches: ['A-OWN'] },
      { lineId: 'b', number: 'MR-B', reserved: 40, quantity: 40, own: 40, ownBatches: ['B-OWN'] },
      { lineId: 'c', number: 'MR-C', reserved: 50, quantity: 60, own: 0, ownBatches: [] },
    ]);
    expect(placed.map((p) => [p.lineId, p.ownQty, p.own.map((x) => [x.batch, x.quantity]), p.fromFree.quantity, p.fromFree.lots.map((x) => [x.batch, x.quantity])])).toEqual([
      ['a', 20, [['A-OWN', 20]], 30, [['FREE-OLD', 30]]],
      ['b', 40, [['B-OWN', 40]], 0, []],
      ['c', 0, [], 50, [['FREE-NEW', 50]]],
    ]);
    // Short of free lots, a hold sits in another job's lot as the last resort, named
    const tight = placeHolds([lot('A-OWN', 30), lot('FREE', 5)], [
      { lineId: 'a', number: 'MR-A', reserved: 10, quantity: 10, own: 10, ownBatches: ['A-OWN'] },
      { lineId: 'c', number: 'MR-C', reserved: 25, quantity: 25, own: 0, ownBatches: [] },
    ]);
    expect(tight[1].fromFree.lots).toEqual([{ ...lot('FREE', 5), boughtFor: null }, { ...lot('A-OWN', 20), boughtFor: 'MR-A' }]);
  });
});
