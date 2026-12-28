import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { othersWin } from '../src/index.ts';

describe('othersWin', () => {
  const players = ['a', 'b', 'c'];

  it('makes everyone else win', () => {
    assert.deepEqual(othersWin(players, 'b'), { winners: ['a', 'c'] });
    assert.deepEqual(othersWin(players, ['a', 'c']), { winners: ['b'] });
  });

  it('is a draw if everyone lost, and null if nobody has', () => {
    assert.deepEqual(othersWin(players, ['c', 'b', 'a']), { draw: true });
    assert.equal(othersWin(players, null), null);
    assert.equal(othersWin(players, []), null);
  });
});
