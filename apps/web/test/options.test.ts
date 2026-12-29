import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Options } from '@gs/sdk';
import { configFrom } from '../src/options.ts';

const options: Options = {
  rounds: { type: 'integer', label: 'Rounds', min: 1, max: 9, default: 3 },
  wild: { type: 'boolean', label: 'Wild', default: true },
  timeMs: { type: 'timeLimit', label: 'Time' },
};

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

describe('configFrom', () => {
  it('turns a submitted form into a config', () => {
    assert.deepEqual(configFrom(options, form({ rounds: '5', wild: 'on', timeMs: '1.5' })), {
      rounds: 5,
      wild: true,
      timeMs: 1500,
    });
  });

  it('takes an unchecked box as false, and a blank time as no limit', () => {
    assert.deepEqual(configFrom(options, form({ rounds: '3', timeMs: '' })), { rounds: 3, wild: false, timeMs: null });
  });
});
