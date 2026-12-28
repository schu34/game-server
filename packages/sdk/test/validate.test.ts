import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fieldsOf, isIntegerInRange, isValidTimeLimit, ok, parseOptions } from '../src/index.ts';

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

describe('isValidTimeLimit', () => {
  it('accepts null and positive integers only', () => {
    for (const value of [null, 1, 10_000]) assert.ok(isValidTimeLimit(value), String(value));
    for (const value of [undefined, 0, -1, 1.5, '10', Infinity, 1e300])
      assert.ok(!isValidTimeLimit(value), String(value));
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

describe('parseOptions', () => {
  const defaults = { rounds: 3, timeMs: null };

  it('fills in the options that were left out', () => {
    for (const input of [undefined, null, {}, { rounds: undefined }]) {
      assert.deepEqual(parseOptions(input, defaults), ok(defaults));
    }
    assert.deepEqual(parseOptions({ rounds: 'x' }, defaults), ok({ rounds: 'x', timeMs: null })); // the game checks it
    assert.deepEqual(parseOptions({ rounds: null }, defaults), ok({ rounds: null, timeMs: null })); // null was given
  });

  it('rejects options it does not know, and configs that are not objects', () => {
    assert.deepEqual(parseOptions({ round: 5 }, defaults), {
      ok: false,
      error: 'Unknown option "round". The options are: rounds, timeMs',
    });
    assert.equal(parseOptions({ constructor: 1 }, defaults).ok, false);
    for (const input of ['rounds', 3, true, [], [3]]) {
      assert.equal(parseOptions(input, defaults).ok, false, JSON.stringify(input));
    }
  });
});
