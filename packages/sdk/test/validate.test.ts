import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fieldsOf, isIntegerInRange } from '../src/index.ts';

describe('isIntegerInRange', () => {
  it('accepts integers in the range, ends included', () => {
    for (const value of [1, 2, 3]) assert.ok(isIntegerInRange(value, 1, 3), String(value));
    assert.ok(isIntegerInRange(Number.MAX_SAFE_INTEGER, 1));
  });

  it('rejects everything else', () => {
    for (const value of [0, 4, 1.5, NaN, Infinity, '2', [2], null, undefined]) {
      assert.ok(!isIntegerInRange(value, 1, 3), String(value));
    }
    assert.ok(!isIntegerInRange(1e300, 1)); // too big to be exact, even with no maximum
  });
});

describe('fieldsOf', () => {
  it("gives an object's fields, and none for anything else", () => {
    assert.equal(fieldsOf({ cell: 3 }).cell, 3);
    for (const input of [undefined, null, 3, 'cell', [1], {}]) {
      assert.equal(fieldsOf(input).cell, undefined, JSON.stringify(input));
    }
    assert.equal(fieldsOf('text').length, undefined);
  });
});
