import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { defineOptions, ok, type ConfigOf } from '../src/index.ts';

const described = {
  rounds: { type: 'integer', label: 'Rounds', min: 1, max: 9, default: 3 },
  wild: { type: 'boolean', label: 'Wild', default: true },
  timeMs: { type: 'timeLimit', label: 'Time' },
} as const;
const { options, parseConfig } = defineOptions(described);
const defaults: ConfigOf<typeof options> = { rounds: 3, wild: true, timeMs: null };

describe('defineOptions', () => {
  it('gives back the description, for clients', () => {
    assert.deepEqual(options, described);
  });

  it('fills in the options that were left out', () => {
    for (const input of [undefined, null, {}, { rounds: undefined }]) {
      assert.deepEqual(parseConfig(input), ok(defaults));
    }
    assert.deepEqual(parseConfig({ wild: false }), ok({ ...defaults, wild: false }));
  });

  it('accepts the values that each type of option allows', () => {
    for (const given of [{ rounds: 1 }, { rounds: 9 }, { wild: true }, { timeMs: null }, { timeMs: 1 }]) {
      assert.deepEqual(parseConfig(given), ok({ ...defaults, ...given }));
    }
  });

  it('rejects any other value, saying what is allowed', () => {
    const errors = {
      rounds: { values: [0, 10, 1.5, '3', null], error: 'rounds must be an integer from 1 to 9' },
      wild: { values: [0, 'true', null], error: 'wild must be true or false' },
      timeMs: { values: [0, -1, 1.5, '10', false, 1e300], error: 'timeMs must be a positive integer or null' },
    };
    for (const [name, { values, error }] of Object.entries(errors)) {
      for (const value of values) assert.deepEqual(parseConfig({ [name]: value }), { ok: false, error });
    }
  });

  it('rejects options it does not know, and configs that are not objects', () => {
    assert.deepEqual(parseConfig({ round: 5 }), {
      ok: false,
      error: 'Unknown option "round". The options are: rounds, wild, timeMs',
    });
    assert.equal(parseConfig({ constructor: 1 }).ok, false);
    for (const input of ['rounds', 3, true, [], [3]]) {
      assert.equal(parseConfig(input).ok, false, JSON.stringify(input));
    }
  });

  it('refuses a default that the option does not allow', () => {
    assert.throws(
      () => defineOptions({ rounds: { type: 'integer', label: 'Rounds', min: 1, max: 9, default: 10 } }),
      /Bad default: rounds must be an integer from 1 to 9/,
    );
  });
});
