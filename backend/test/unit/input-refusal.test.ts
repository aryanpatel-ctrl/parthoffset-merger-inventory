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
