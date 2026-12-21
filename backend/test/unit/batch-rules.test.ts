/**
 * Batch rules (no database): dates, the expiry a delivery comes with, expired and blocked batches, what a movement of
 * such a batch may do, retests and extensions.
 */
import { describe, expect, test } from 'vitest';
import { addDays, BatchState, checkBatchMove, checkDate, checkExtension, checkRetest, isDate, isExpired, isUsableBatch, receivedExpiry, unusableWhy } from '../../src/modules/stock/domain/batch-rules';

const batch = (expiryDate: string | null, status: BatchState['status'] = 'usable', name = 'B1'): BatchState => ({ batch: name, expiryDate, status });

describe('dates and expiry', () => {
  test('a real calendar date only; days added across months and years', () => {
    expect([isDate('2026-10-30'), isDate('2026-02-30'), isDate('30-10-2026'), isDate(20261030)]).toEqual([true, false, false, false]);
    expect(() => checkDate('2026-13-01', 'The expiry date')).toThrow('The expiry date is a date like 2026-10-30 ("2026-13-01")');
    expect(addDays('2026-10-30', 180)).toBe('2027-04-28');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });

  test('expired from the day after its expiry date; blocked or expired batches are not usable; no batch record: usable', () => {
    expect([isExpired(batch('2026-10-30'), '2026-10-30'), isExpired(batch('2026-10-30'), '2026-10-31'), isExpired(batch(null), '2099-01-01')]).toEqual([false, true, false]);
    expect([isUsableBatch(batch('2026-10-30'), '2026-10-30'), isUsableBatch(batch('2026-11-30', 'blocked'), '2026-10-30'), isUsableBatch(null, '2026-10-30')]).toEqual([true, false, true]);
    expect(unusableWhy('Cyan', batch('2026-10-29'), '2026-10-30')).toBe('batch B1 of Cyan expired on 2026-10-29');
    expect(unusableWhy('Cyan', batch('2026-12-31', 'blocked'), '2026-10-30')).toBe('batch B1 of Cyan failed its retest: it is blocked (a retest that passes releases it)');
  });

  test('a delivery\'s expiry: the supplier\'s, else the batch\'s own, else receipt date + shelf life, else none; one batch, one expiry date', () => {
    expect(receivedExpiry('Line 1', { entered: '2027-03-31', receiptDate: '2026-10-30', shelfLifeDays: 90, batch: null })).toEqual({ expiryDate: '2027-03-31', from: 'supplier' });
    expect(receivedExpiry('Line 1', { receiptDate: '2026-10-30', shelfLifeDays: 90, batch: batch('2027-01-15') })).toEqual({ expiryDate: '2027-01-15', from: 'batch' });
    expect(receivedExpiry('Line 1', { receiptDate: '2026-10-30', shelfLifeDays: 90, batch: null })).toEqual({ expiryDate: '2027-01-28', from: 'shelf_life' });
    expect(receivedExpiry('Line 1', { receiptDate: '2026-10-30', shelfLifeDays: null, batch: batch(null) })).toEqual({ expiryDate: null, from: null });
    expect(() => receivedExpiry('Line 2', { entered: '2027-02-01', receiptDate: '2026-10-30', shelfLifeDays: null, batch: batch('2027-01-15') })).toThrow('Line 2: batch B1 already has the expiry date 2027-01-15 (one batch, one expiry date)');
    expect(receivedExpiry('Line 1', { entered: '2027-01-15', receiptDate: '2026-10-30', shelfLifeDays: null, batch: batch('2027-01-15') }).from).toBe('supplier');
  });
});

describe('what an expired or blocked batch may do', () => {
  const on = '2026-10-30';
  const expired = batch('2026-10-01');
  test('never issued (expired: retest or scrap it; blocked: never)', () => {
    expect(() => checkBatchMove({ at: 'Line 1', movementType: 'issue', itemName: 'Cyan', from: expired }, on)).toThrow('Line 1: batch B1 of Cyan expired on 2026-10-01: expired stock is never issued (retest it with a new expiry date, or scrap it)');
    expect(() => checkBatchMove({ at: 'Line 1', movementType: 'issue', itemName: 'Cyan', from: batch('2027-01-01', 'blocked') }, on)).toThrow(/failed its retest: it is blocked .*: its stock is never issued$/);
    // Issued to a job's work in process (M0g: an issue by its attribute, not its name): the same
    expect(() => checkBatchMove({ at: 'Line 1', movementType: 'issue_to_job', itemName: 'Cyan', from: expired, into: { usable: false, state: expired, batchChange: false, sameRoot: true } }, on))
      .toThrow(/^Line 1: batch B1 of Cyan expired on 2026-10-01: expired stock is never issued/);
    // Scrapped or adjusted away: allowed (that is how expired stock leaves)
    expect(() => checkBatchMove({ at: 'Line 1', movementType: 'scrap', itemName: 'Cyan', from: expired }, on)).not.toThrow();
    expect(() => checkBatchMove({ at: 'Line 1', movementType: 'adjustment_out', itemName: 'Cyan', from: expired }, on)).not.toThrow();
    // Issued on a date it was still good (a back-dated issue)
    expect(() => checkBatchMove({ at: 'Line 1', movementType: 'issue', itemName: 'Cyan', from: expired }, '2026-09-30')).not.toThrow();
  });

  test('never moved into usable stock (only into blocked stock, quarantine or scrap); nothing usable moves into an expired batch', () => {
    const toUsable = { usable: true, state: expired, batchChange: false, sameRoot: true };
    expect(() => checkBatchMove({ at: 'Line 1', movementType: 'transfer', itemName: 'Cyan', from: expired, into: toUsable }, on)).toThrow('Line 1: batch B1 of Cyan expired on 2026-10-01: its stock can\'t be moved into usable stock (only into blocked stock, a quarantine or a scrap location)');
    expect(() => checkBatchMove({ at: 'Line 1', movementType: 'transfer', itemName: 'Cyan', from: expired, into: { ...toUsable, usable: false } }, on)).not.toThrow();
    expect(() => checkBatchMove({ at: 'Line 1', movementType: 'transfer', itemName: 'Cyan', from: batch('2027-01-01'), into: { usable: true, state: batch('2026-10-01', 'usable', 'B2'), batchChange: true, sameRoot: false } }, on))
      .toThrow('Line 1: batch B2 of Cyan expired on 2026-10-01: stock can\'t be moved into it as usable stock');
  });

  test('a batch change never gives stock a longer life; a blocked batch\'s stock stays in it; a batch made from it follows it', () => {
    const from = batch('2026-12-31');
    const longer = { usable: false, state: batch('2027-06-30', 'usable', 'B2'), batchChange: true, sameRoot: false };
    expect(() => checkBatchMove({ at: 'Line 1', movementType: 'transfer', itemName: 'Cyan', from, into: longer }, on))
      .toThrow('Line 1: batch B2 keeps until 2027-06-30, batch B1 only until 2026-12-31: moving the stock into it would give it a longer life (retest or extend batch B1 first)');
    expect(() => checkBatchMove({ at: 'Line 1', movementType: 'transfer', itemName: 'Cyan', from, into: { ...longer, state: batch(null, 'usable', 'B2') } }, on)).toThrow(/batch B2 has no expiry date/);
    expect(() => checkBatchMove({ at: 'Line 1', movementType: 'transfer', itemName: 'Cyan', from, into: { ...longer, state: batch('2026-11-30', 'usable', 'B2') } }, on)).not.toThrow();
    expect(() => checkBatchMove({ at: 'Line 1', movementType: 'transfer', itemName: 'Cyan', from: batch('2027-01-01', 'blocked'), into: { ...longer, state: batch('2026-11-30', 'usable', 'B2') } }, on)).toThrow('Line 1: batch B1 of Cyan failed its retest: its stock stays in its own batch');
    // A new batch made from it follows it (same root): the move is its own
    expect(() => checkBatchMove({ at: 'Line 1', movementType: 'transfer', itemName: 'Cyan', from, into: { usable: false, state: from, batchChange: true, sameRoot: true } }, on)).not.toThrow();
  });
});

describe('retests and extensions', () => {
  const today = '2026-10-30';
  test('a retest that passes gives a new expiry date after the QC date and not in the past; one that fails needs what it found', () => {
    expect(checkRetest(batch('2026-10-01'), { result: 'pass', newExpiryDate: '2027-01-31' }, today)).toEqual({ result: 'pass', newExpiryDate: '2027-01-31', inspectedOn: today, notes: null });
    expect(() => checkRetest(batch('2026-10-01'), { result: 'ok' }, today)).toThrow('The retest result is pass or fail');
    expect(() => checkRetest(batch('2026-10-01'), { result: 'pass' }, today)).toThrow('A retest that passes gives the batch its new expiry date');
    expect(() => checkRetest(batch('2026-10-01'), { result: 'pass', newExpiryDate: '2026-10-28', inspectedOn: '2026-10-25' }, today)).toThrow('The new expiry date 2026-10-28 must be after the QC date (2026-10-25) and not in the past');
    expect(() => checkRetest(batch('2026-10-01'), { result: 'pass', newExpiryDate: '2027-01-31', inspectedOn: '2026-11-02' }, today)).toThrow("The QC date can't be in the future (2026-11-02)");
    // A pass may shorten the life (the test decides) and releases a blocked batch
    expect(checkRetest(batch('2027-06-30', 'blocked'), { result: 'pass', newExpiryDate: '2027-01-31' }, today).newExpiryDate).toBe('2027-01-31');
    expect(() => checkRetest(batch('2026-10-01'), { result: 'fail', notes: 'bad' }, today)).toThrow('Write what the retest found (at least 5 characters)');
    expect(() => checkRetest(batch('2026-10-01'), { result: 'fail', notes: 'viscosity out of range', newExpiryDate: '2027-01-31' }, today)).toThrow('A failed retest gives no new expiry date: the batch is blocked');
    expect(() => checkRetest(batch('2026-10-01', 'blocked'), { result: 'fail', notes: 'viscosity out of range' }, today)).toThrow('Batch B1 is already blocked by a failed retest');
    expect(checkRetest(batch('2026-10-01'), { result: 'fail', notes: ' viscosity out of range ', inspectedOn: '2026-10-29' }, today)).toEqual({ result: 'fail', newExpiryDate: null, inspectedOn: '2026-10-29', notes: 'viscosity out of range' });
  });

  test('an extension: a later date than the batch has, not in the past, with its reason and QC result; never of a blocked batch or one without expiry', () => {
    const ok = { newExpiryDate: '2027-03-31', reason: 'shelf test passed', qcResult: 'Lab report LR-221: viscosity in spec' };
    expect(checkExtension(batch('2026-12-31'), ok, today)).toEqual({ ...ok, inspectedOn: today });
    expect(() => checkExtension(batch('2026-12-31'), { ...ok, newExpiryDate: '2026-12-31' }, today)).toThrow('An extension gives a later expiry date than 2026-12-31 (2026-12-31)');
    expect(() => checkExtension(batch('2026-09-30'), { ...ok, newExpiryDate: '2026-10-15' }, today)).toThrow('The new expiry date 2026-10-15 is in the past');
    expect(() => checkExtension(batch('2026-12-31'), { ...ok, reason: 'ok' }, today)).toThrow('Give the reason for extending the expiry (at least 5 characters)');
    expect(() => checkExtension(batch('2026-12-31'), { ...ok, qcResult: ' ' }, today)).toThrow('Give the QC result the extension rests on (the test and what it found)');
    expect(() => checkExtension(batch(null), ok, today)).toThrow('Batch B1 has no expiry date: there is nothing to extend');
    expect(() => checkExtension(batch('2026-12-31', 'blocked'), ok, today)).toThrow('Batch B1 failed its retest: only a retest that passes releases it');
  });
});

describe('a lot on a Quality Hold (owner 2026-12-21, plan.txt step 25: unavailable even after it has been issued to a job)', () => {
  const on = '2026-10-30';
  const held = batch('2027-01-01', 'held');
  const rejected = batch('2027-01-01', 'rejected');
  const move = (movementType: string, from: BatchState, into?: { usable: boolean }) => () => checkBatchMove({ at: 'Line 1', movementType, itemName: 'Paper', from, ...(into ? { into: { ...into, state: from, batchChange: false, sameRoot: true } } : {}) }, on);
  test('not usable; why says the hold, or that it was rejected on it', () => {
    expect([isUsableBatch(held, on), isUsableBatch(rejected, on)]).toEqual([false, false]);
    expect(unusableWhy('Paper', held, on)).toBe('batch B1 of Paper is on a Quality Hold: it is not used until QC releases it');
    expect(unusableWhy('Paper', rejected, on)).toBe('batch B1 of Paper was rejected on its Quality Hold: it is only returned to the supplier or scrapped');
  });
  test('never issued, sent to a job worker, supplied, delivered, used by a Material Issue or moved into usable stock', () => {
    for (const t of ['issue', 'issue_to_job']) expect(move(t, held)).toThrow(/is on a Quality Hold: .*: its stock is never issued$/);
    for (const t of ['to_job_worker', 'supply_to_job_worker', 'delivery', 'material_issue', 'repack_out']) expect(move(t, rejected)).toThrow(/rejected on its Quality Hold: .*: its stock goes nowhere it would be used$/);
    expect(move('transfer', held, { usable: true })).toThrow(/: its stock can't be moved into usable stock/);
    expect(move('return_from_job', held, { usable: true })).toThrow(/: its stock can't be moved into usable stock/);
  });
  test('what a job already used is still booked; into blocked stock, back from a job worker, to the supplier, scrapped or counted: allowed', () => {
    for (const t of ['used_by_job', 'used_at_job_worker', 'return_supplier', 'scrap', 'adjustment_out', 'material_receipt']) expect(move(t, held)).not.toThrow();
    expect(move('transfer', held, { usable: false })).not.toThrow();
    expect(move('return_from_job', rejected, { usable: false })).not.toThrow();
    expect(move('back_from_job_worker', held, { usable: false })).not.toThrow();
    expect(() => checkBatchMove({ at: 'Line 1', movementType: 'transfer', itemName: 'Paper', from: held, into: { usable: false, state: null, batchChange: true, sameRoot: false } }, on))
      .toThrow('Line 1: batch B1 of Paper is on a Quality Hold: it is not used until QC releases it: its stock stays in its own batch');
  });
  test('not retested and its expiry not extended: the hold is released or rejected', () => {
    expect(() => checkRetest(held, { result: 'pass', newExpiryDate: '2027-06-01' }, on)).toThrow('Batch B1 is on a Quality Hold: its hold is released or rejected, not retested');
    expect(() => checkRetest(rejected, { result: 'fail', notes: 'foreign object' }, on)).toThrow('Batch B1 is rejected on its Quality Hold: it is not retested');
    expect(() => checkExtension(held, { newExpiryDate: '2027-06-01', reason: 'still good', qcResult: 'ok' }, on)).toThrow('Batch B1 is on a Quality Hold: its expiry is not extended');
  });
});
