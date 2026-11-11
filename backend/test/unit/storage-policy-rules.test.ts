/** Where an item is kept at a plant: which row applies and its checks (no database) */
import { describe, expect, test } from 'vitest';
import { assertSaysSomething, checkStoragePolicy, StorageRow, storagePolicyFor } from '../../src/modules/stock/domain/storage-policy-rules';

const row = (o: Partial<StorageRow>): StorageRow => ({
  id: 'r', plantId: 'ahd', itemId: null, itemType: null, receivingLocationId: null, issueLocationId: null, allowedLocationIds: [], storageConditions: null, floorMin: null, floorMax: null, replenishFromLocationId: null, ...o,
});
const at = { plantId: 'ahd', itemId: 'cyan', itemType: 'ink' };
const item = { plantId: 'ahd', itemId: 'cyan' };

describe('which row applies', () => {
  test('none: nothing set, and each form keeps asking as it does', () => {
    expect(storagePolicyFor([], at)).toEqual({ receivingLocationId: null, issueLocationId: null, allowedLocationIds: [], storageConditions: null, floorMin: null, floorMax: null, replenishFromLocationId: null });
  });
  test('the item\'s own figure wins; what it leaves empty comes from its type', () => {
    const got = storagePolicyFor([row({ itemType: 'ink', receivingLocationId: 'main', storageConditions: 'Cool', allowedLocationIds: ['main', 'floor'] }), row({ itemId: 'cyan', receivingLocationId: 'cold' })], at);
    expect(got).toMatchObject({ receivingLocationId: 'cold', storageConditions: 'Cool', allowedLocationIds: ['main', 'floor'] });
  });
  test('another plant\'s row or another type\'s is not read', () => {
    expect(storagePolicyFor([row({ plantId: 'vapi', itemId: 'cyan', receivingLocationId: 'x' }), row({ itemType: 'paper', receivingLocationId: 'y' })], at).receivingLocationId).toBeNull();
  });
});

describe('its checks', () => {
  test('one item or one type', () => {
    expect(() => checkStoragePolicy({ plantId: 'ahd' })).toThrow(/one item or one item type/);
    expect(() => checkStoragePolicy({ ...item, itemType: 'ink' })).toThrow(/one item or one item type/);
  });
  test('floor figures are for one item, with a Max above the Min and the store that fills it', () => {
    expect(() => checkStoragePolicy({ plantId: 'ahd', itemType: 'ink', floorMax: 9 })).toThrow(/for one item/);
    expect(() => checkStoragePolicy({ ...item, floorMin: 9, floorMax: 9, replenishFromLocationId: 'main' })).toThrow(/must be above/);
    expect(() => checkStoragePolicy({ ...item, floorMin: 9 })).toThrow(/needs its floor Max/);
    expect(() => checkStoragePolicy({ ...item, floorMin: 1, floorMax: 9 })).toThrow(/store that fills/);
    expect(checkStoragePolicy({ ...item, floorMin: 1, floorMax: 9, replenishFromLocationId: 'main' })).toMatchObject({ floorMin: 1, floorMax: 9 });
    expect(() => checkStoragePolicy({ ...item, floorMin: -1, floorMax: 9 })).toThrow(/below 0/);
  });
  test('the places it names stay inside the allowed list, with the list\'s repeats gone', () => {
    expect(() => checkStoragePolicy({ ...item, allowedLocationIds: ['main'], receivingLocationId: 'cold' })).toThrow(/receiving location must be/);
    expect(() => checkStoragePolicy({ ...item, allowedLocationIds: ['main'], issueLocationId: 'cold' })).toThrow(/issue location must be/);
    expect(() => checkStoragePolicy({ ...item, allowedLocationIds: ['main'], replenishFromLocationId: 'cold' })).toThrow(/fills the floor must be/);
    expect(checkStoragePolicy({ ...item, allowedLocationIds: ['main', 'main'], receivingLocationId: 'main' }).allowedLocationIds).toEqual(['main']);
  });
  test('a row that says nothing is refused', () => {
    expect(() => assertSaysSomething(checkStoragePolicy({ ...item, storageConditions: '   ' }))).toThrow(/at least one/);
    expect(() => assertSaysSomething(checkStoragePolicy({ ...item, storageConditions: 'Cool and dry' }))).not.toThrow();
  });
});
