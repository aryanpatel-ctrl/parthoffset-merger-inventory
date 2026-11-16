/** What the database refuses, in plain words: a deadlock says try again, whichever error wraps it */
import { describe, expect, test } from 'vitest';
import { inputRefusal } from '../../src/common/input-refusal';

describe('a deadlock', () => {
  test('is a 409 that says nothing was saved, on the error or on the driver error it wraps', () => {
    const word = 'Someone else was changing the same stock at this moment: nothing was saved, try again';
    expect(inputRefusal({ code: '40P01' })).toMatchObject({ message: word, httpStatus: 409 });
    expect(inputRefusal({ cause: { code: '40P01' } })).toMatchObject({ message: word, httpStatus: 409 });
    expect(inputRefusal({ code: '42P01' })).toBeNull();
  });
});

describe('a duplicate or a missing link no service caught (Phase 1e: never a 500)', () => {
  test('a second one of a kind is a 409 DUPLICATE; a link to nothing a 422; removing what is still used a 409 IN_USE', () => {
    expect(inputRefusal({ code: '23505' })).toMatchObject({ httpStatus: 409, code: 'DUPLICATE', message: expect.stringMatching(/already recorded/) });
    expect(inputRefusal({ cause: { code: '23503', detail: 'Key (item_id)=(x) is not present in table "items".' } })).toMatchObject({ httpStatus: 422, code: 'MISSING_LINK' });
    expect(inputRefusal({ code: '23503', detail: 'Key (id)=(x) is still referenced from table "po_lines".' })).toMatchObject({ httpStatus: 409, code: 'IN_USE' });
  });
});
