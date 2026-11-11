/**
 * Availability: Free Stock = Eligible Stock − Firm Reservations. The owner's example: 300 sheets needed, 200 free, 100 short;
 * magenta 0.10 Kg, 0.08 free, 0.02 short; cyan 0.12, 0.20 free, none short. Stock held for another job is never free, and a
 * PO shows beside a shortage and never reduces it.
 */
import { describe, expect, test } from 'vitest';
import { availabilityOf, Lot, pictureOf } from '../../src/modules/production/domain/job-availability';

const base = { required: 0, stillNeeded: 0, eligible: 0, heldForThisJob: 0, heldForOthers: 0, incoming: [] };

describe('the owner\'s report', () => {
  test.each([['FBB 350 GSM', 300, 200, 200, 100], ['Cyan Ink', 0.12, 0.2, 0.2, 0], ['Magenta Ink', 0.1, 0.08, 0.08, 0.02], ['Carton Glue', 2.5, 3, 3, 0]])('%s', (_n, needed, eligible, free, shortage) => {
    expect(availabilityOf({ ...base, required: needed, stillNeeded: needed, eligible })).toMatchObject({ free, shortage });
  });
});

describe('what counts', () => {
  test('free is eligible less all firm reservations', () => {
    expect(availabilityOf({ ...base, eligible: 100, heldForThisJob: 30, heldForOthers: 50 }).free).toBe(20);
  });

  test('what is held for this job covers it; what is held for another never does', () => {
    expect(availabilityOf({ ...base, stillNeeded: 40, eligible: 100, heldForThisJob: 30, heldForOthers: 60 })).toMatchObject({ free: 10, shortage: 0 });
    expect(availabilityOf({ ...base, stillNeeded: 40, eligible: 100, heldForOthers: 100 })).toMatchObject({ free: 0, shortage: 40 });
  });

  test('what is already issued is not asked again', () => {
    expect(availabilityOf({ ...base, required: 100, stillNeeded: 20, eligible: 20 }).shortage).toBe(0);
  });

  test('a PO shows beside the shortage and never reduces it', () => {
    const covered = availabilityOf({ ...base, stillNeeded: 100, incoming: [{ number: 'PO-1', quantity: 150, expectedOn: '2026-11-20' }] });
    expect(covered).toMatchObject({ shortage: 100, incoming: 150, state: 'waiting_supply' });
    expect(availabilityOf({ ...base, stillNeeded: 100, incoming: [{ number: 'PO-1', quantity: 50, expectedOn: null }] }).state).toBe('short');
    expect(availabilityOf({ ...base, stillNeeded: 10, eligible: 10 }).state).toBe('covered');
  });
});

describe('what a material\'s stock is', () => {
  const lot = (over: Partial<Lot>): Lot => ({ plantId: 'ahd', locationName: 'Main Store', kind: 'store', stockType: 'unrestricted', special: '', batchOk: true, quantity: 10, ...over });
  const USABLE = ['store', 'production'];

  test('only usable stock at this plant is eligible, by place', () => {
    const p = pictureOf([lot({}), lot({ quantity: 5 }), lot({ locationName: 'Press Floor', kind: 'production' })], 'ahd', USABLE);
    expect(p.eligible).toEqual([{ locationName: 'Main Store', kind: 'store', quantity: 15 }, { locationName: 'Press Floor', kind: 'production', quantity: 10 }]);
  });

  test('QC hold, blocked, expired, job stock and scrap or WIP are each named, and none is eligible', () => {
    const p = pictureOf([
      lot({ stockType: 'quality', quantity: 1 }), lot({ stockType: 'blocked', quantity: 2 }), lot({ batchOk: false, quantity: 3 }), lot({ special: 'job', quantity: 4 }),
      lot({ kind: 'scrap', locationName: 'Scrap', quantity: 5 }), lot({ kind: 'wip', locationName: 'WIP', quantity: 6 }),
    ], 'ahd', USABLE);
    expect(p.eligible).toEqual([]);
    expect(p.notEligible).toEqual({ qc: 1, blocked: 2, expired: 3, jobSpecific: 4, otherPlaces: 11 });
  });

  test('usable stock at another plant is not this plant\'s: a transfer would bring it', () => {
    const p = pictureOf([lot({ plantId: 'vapi', quantity: 7 })], 'ahd', USABLE);
    expect([p.eligible, p.otherPlants]).toEqual([[], 7]);
  });
});
