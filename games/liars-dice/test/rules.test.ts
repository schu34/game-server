import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { playMove, startGame, testSeed, unwrap } from '@gs/sdk/testing';
import {
  countFace,
  liarsDice,
  roll,
  type Dice,
  type LiarsDiceMove,
  type LiarsDiceState,
  type LiarsDiceView,
} from '../src/index.ts';

/** A game in which these dice have just been rolled. Players with none are out. */
function rolled(dice: Dice, config?: unknown): LiarsDiceState {
  const diceLeft = Object.fromEntries(Object.entries(dice).map(([player, own]) => [player, own.length]));
  return { ...startGame(liarsDice, Object.keys(dice), config), dice, diceLeft };
}

const bid = (quantity: number, face: number): LiarsDiceMove => ({ action: 'bid', quantity, face });
const liar: LiarsDiceMove = { action: 'liar' };

/** Make moves in order, as whoever's turn it is. */
function play(state: LiarsDiceState, ...moves: LiarsDiceMove[]): LiarsDiceState {
  for (const input of moves) {
    const [player] = liarsDice.activePlayers(state) as [string];
    state = playMove(liarsDice, state, player, input);
  }
  return state;
}

const view = (state: LiarsDiceState, viewer: string | null) => liarsDice.view!(state, viewer) as LiarsDiceView;

/** Three 4s with ones wild, two without. */
const TABLE: Dice = { a: [1, 4], b: [2, 4], c: [3, 6] };

describe("liar's dice rolls", () => {
  it('rolls the same dice for the same seed, round and player, and different ones otherwise', () => {
    const dice = roll(testSeed('s'), 1, 'a', 10);
    assert.deepEqual(roll(testSeed('s'), 1, 'a', 10), dice);
    assert.notDeepEqual(roll(testSeed('t'), 1, 'a', 10), dice);
    assert.notDeepEqual(roll(testSeed('s'), 2, 'a', 10), dice);
    assert.notDeepEqual(roll(testSeed('s'), 1, 'b', 10), dice);
  });

  it('rolls faces from 1 to 6', () => {
    assert.deepEqual([...new Set(roll(testSeed('s'), 1, 'a', 200))], [1, 2, 3, 4, 5, 6]);
  });

  it('counts ones as every face only when they are wild', () => {
    assert.equal(countFace(TABLE, 4, true), 3);
    assert.equal(countFace(TABLE, 4, false), 2);
    assert.equal(countFace(TABLE, 1, true), 1);
  });
});

describe("liar's dice rules", () => {
  it('is for two to six players', () => {
    assert.deepEqual([liarsDice.minPlayers, liarsDice.maxPlayers], [2, 6]);
  });

  it('validates config', () => {
    assert.deepEqual(unwrap(liarsDice.parseConfig(undefined)), { dice: 5, onesWild: true, turnTimeMs: null });
    for (const dice of [1, 10]) {
      const config = { dice, onesWild: false, turnTimeMs: 1000 };
      assert.deepEqual(unwrap(liarsDice.parseConfig(config)), config);
    }
    for (const bad of [
      { dice: 0 },
      { dice: 11 },
      { dice: 1.5 },
      { dice: '3' },
      { onesWild: 1 },
      { turnTimeMs: 0 },
      { die: 3 },
    ]) {
      assert.equal(liarsDice.parseConfig(bad).ok, false, JSON.stringify(bad));
    }
  });

  it('rejects malformed moves and keeps only the fields it needs', () => {
    const state = rolled(TABLE);
    const bad = [null, undefined, 'liar', {}, { action: 'pass' }, { action: 'bid' }];
    const badBids = [bid(0, 4), bid(7, 4), bid(1.5, 4), bid(1, 0), bid(1, 7), { ...bid(1, 4), quantity: '1' }];
    for (const input of [...bad, ...badBids]) {
      assert.equal(liarsDice.parseMove(input, state, 'a').ok, false, JSON.stringify(input));
    }
    assert.deepEqual(unwrap(liarsDice.parseMove({ ...bid(6, 4), extra: 1 }, state, 'a')), bid(6, 4));
    assert.deepEqual(unwrap(liarsDice.parseMove({ ...liar, extra: 1 }, play(state, bid(1, 2)), 'b')), liar);
  });

  it('needs each bid to beat the last', () => {
    const state = play(rolled(TABLE), bid(2, 4));
    for (const [quantity, face] of [
      [2, 4],
      [2, 3],
      [1, 6],
    ] as const) {
      assert.equal(liarsDice.parseMove(bid(quantity, face), state, 'b').ok, false, `${quantity} x ${face}`);
    }
    assert.ok(liarsDice.parseMove(bid(2, 5), state, 'b').ok);
    assert.ok(liarsDice.parseMove(bid(3, 1), state, 'b').ok);
  });

  it('allows a call only once there is a bid, including the highest bid possible', () => {
    const state = rolled(TABLE);
    assert.equal(liarsDice.parseMove(liar, state, 'a').ok, false);
    assert.ok(liarsDice.parseMove(liar, play(state, bid(6, 6)), 'b').ok);
  });

  it('takes turns in order, and rejects everyone else', () => {
    let state = rolled(TABLE);
    for (const [i, player] of ['a', 'b', 'c', 'a'].entries()) {
      assert.deepEqual(liarsDice.activePlayers(state), [player]);
      for (const other of ['a', 'b', 'c'].filter((p) => p !== player)) {
        const result = liarsDice.parseMove(bid(6, 6), state, other);
        assert.equal(!result.ok && result.code, 'NOT_YOUR_TURN');
      }
      state = play(state, bid(1, i + 1));
    }
  });

  it('a true bid costs the caller a die, and they start the next round', () => {
    const state = play(rolled(TABLE), bid(3, 4), liar);
    assert.deepEqual(state.history, [
      { round: 1, bids: [{ player: 'a', quantity: 3, face: 4 }], caller: 'b', dice: TABLE, count: 3, loser: 'b' },
    ]);
    assert.deepEqual(state.diceLeft, { a: 2, b: 1, c: 2 });
    assert.equal(state.round, 2);
    assert.equal(state.turn, 'b');
    assert.deepEqual(state.bids, []);
    for (const [player, left] of Object.entries(state.diceLeft)) {
      assert.deepEqual(state.dice[player], roll(testSeed('seed'), 2, player, left));
    }
  });

  it('a false bid costs the bidder a die, and they start the next round', () => {
    const state = play(rolled(TABLE, { onesWild: false }), bid(3, 4), liar);
    assert.equal(state.history[0]!.count, 2);
    assert.deepEqual(state.diceLeft, { a: 1, b: 2, c: 2 });
    assert.equal(state.turn, 'a');
  });

  it('a player who loses their last die is out, and is skipped from then on', () => {
    let state = play(rolled({ a: [2, 2], b: [3], c: [4, 4] }), bid(1, 2), bid(2, 3), liar);
    assert.deepEqual(state.diceLeft, { a: 2, b: 0, c: 2 });
    assert.equal(state.turn, 'c'); // b can't start, so the next player does
    state = play(state, bid(1, 2), bid(1, 3));
    assert.equal(state.turn, 'c'); // from a straight past b
    const result = liarsDice.parseMove(bid(2, 2), state, 'b');
    assert.equal(!result.ok && result.code, 'NOT_YOUR_TURN');
  });

  it('wraps round the table when the last player in order goes out', () => {
    const state = play({ ...rolled({ a: [2, 2], b: [3, 3], c: [4] }), turn: 'c' }, bid(5, 6), liar);
    assert.equal(state.turn, 'a');
  });

  it('ends when only one player has dice', () => {
    const before = play(rolled({ a: [2], b: [3], c: [] }), bid(2, 2));
    assert.equal(liarsDice.outcome(before), null);
    const state = play(before, liar);
    assert.deepEqual(liarsDice.outcome(state), { winners: ['b'] });
    assert.deepEqual(liarsDice.activePlayers(state), []);
    assert.deepEqual(state.dice, {});
    assert.equal(state.round, 1);
    assert.equal(state.history.length, 1);
  });

  it('makes the lowest bid for a player who runs out of time when there is no bid yet', () => {
    const start = startGame(liarsDice, ['a', 'b'], { turnTimeMs: 1000 });
    assert.equal(liarsDice.deadline!(start), 1000);
    const state = liarsDice.onDeadline!(start, { now: 1000 });
    assert.deepEqual(state.bids, [{ player: 'a', quantity: 1, face: 1 }]);
    assert.equal(state.turn, 'b');
    assert.equal(liarsDice.deadline!(state), 2000);
  });

  it('calls liar for a player who runs out of time after a bid', () => {
    const state = liarsDice.onDeadline!(play(rolled(TABLE, { turnTimeMs: 1000 }), bid(3, 4)), { now: 1000 });
    assert.equal(state.history[0]!.caller, 'b');
    assert.deepEqual(state.diceLeft, { a: 2, b: 1, c: 2 });
    assert.equal(liarsDice.deadline!(state), 2000);
  });

  it('never changes the state it is given', () => {
    const state = play(rolled(TABLE), bid(3, 4));
    const before = structuredClone(state);
    play(state, liar);
    play(state, bid(4, 4));
    assert.deepEqual(state, before);
  });
});

describe("liar's dice view", () => {
  it('shows players only their own dice, and spectators none', () => {
    const state = play(rolled(TABLE), bid(1, 2));
    const shared = {
      onesWild: true,
      turnTimeMs: null,
      round: 1,
      order: ['a', 'b', 'c'],
      diceLeft: { a: 2, b: 2, c: 2 },
      bids: [{ player: 'a', quantity: 1, face: 2 }],
      turn: 'b',
      history: [],
    };
    // Whole views, so that anything extra (the seed, other dice) fails.
    assert.deepEqual(view(state, 'a'), { ...shared, yourDice: [1, 4] });
    assert.deepEqual(view(state, 'b'), { ...shared, yourDice: [2, 4] });
    assert.deepEqual(view(state, null), { ...shared, yourDice: [] });
  });

  it('reveals a finished round to everyone, but not the new dice', () => {
    const state = play(rolled(TABLE), bid(3, 4), liar);
    for (const viewer of ['a', 'b', 'c', null]) {
      const seen = view(state, viewer);
      assert.deepEqual(seen.history[0]!.dice, TABLE);
      assert.deepEqual(seen.yourDice, viewer === null ? [] : state.dice[viewer]);
      assert.ok(!('dice' in seen) && !('seed' in seen));
    }
  });

  it('gives a player who is out no dice', () => {
    const state = play(rolled({ a: [2, 2], b: [3], c: [4, 4] }), bid(1, 2), bid(2, 3), liar);
    assert.deepEqual(view(state, 'b').yourDice, []);
  });
});
