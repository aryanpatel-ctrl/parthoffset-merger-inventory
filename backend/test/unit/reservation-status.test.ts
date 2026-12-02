/**
 * Stock reservation in ERPNext's words (BUILD-PLAN Phase 4): each job MR line's word and the job's, with ERPNext's bug
 * 19 left out (it said "Stock Reserved" while an item held nothing)
 */
import { describe, expect, test } from 'vitest';
import { jobReservation, lineReservation } from '../../src/modules/stock/domain/reservation-status';

const line = (over: Partial<Parameters<typeof lineReservation>[0]> = {}) => lineReservation({ mrStatus: 'approved', decision: 'approved', toIssue: 100, issued: 0, reserved: 100, released: false, open: true, ...over });

describe('stock reservation words', () => {
  test('a line: Reserved, Partially Reserved, Not Reserved, Unreserved, Partially Delivered, Delivered, Closed, Cancelled', () => {
    expect(line()).toBe('Reserved');
    expect(line({ reserved: 40 })).toBe('Partially Reserved');
    expect(line({ reserved: 0 })).toBe('Not Reserved');
    expect(line({ reserved: 0, released: true })).toBe('Unreserved');
    expect(line({ issued: 30, toIssue: 70, reserved: 70 })).toBe('Partially Delivered');
    expect(line({ issued: 100, toIssue: 0, reserved: 0 })).toBe('Delivered');
    expect(line({ decision: 'rejected' })).toBe('Closed');
    expect(line({ mrStatus: 'cancelled' })).toBe('Cancelled');
    expect(line({ decision: 'pending', reserved: 0 })).toBe('Not Reserved');
  });

  test('the job: Stock Reserved only when every line still needing stock holds all of it; a line holding nothing makes it partial', () => {
    expect(jobReservation([{ need: 100, reserved: 100 }, { need: 5, reserved: 5 }])).toBe('Stock Reserved');
    expect(jobReservation([{ need: 100, reserved: 100 }, { need: 5, reserved: 0 }])).toBe('Stock Partially Reserved');
    expect(jobReservation([{ need: 100, reserved: 0 }])).toBeNull();
    // Lines with nothing left to issue are not asked
    expect(jobReservation([{ need: 0, reserved: 0 }, { need: 10, reserved: 10 }])).toBe('Stock Reserved');
  });
});
