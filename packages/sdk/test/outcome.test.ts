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

  it('throws if a loser is not one of the players, rather than letting everyone win', () => {
    assert.throws(() => othersWin(players, 'z'), /z is not one of the players/);
    assert.throws(() => othersWin(players, ['a', 'z']), /z is not one of the players/);
  });
});
