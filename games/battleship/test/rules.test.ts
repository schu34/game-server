import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { playMove, playTogether, startGame, unwrap } from '@gs/sdk/testing';
import {
  battleship,
  canPlace,
  cellsOf,
  SHIPS,
  type BattleshipState,
  type BattleshipView,
  type Cell,
  type Fleet,
} from '../src/index.ts';

/** One ship in each of the first five rows, from the left edge. */
const FLEET: Fleet = {
  carrier: { row: 0, column: 0, direction: 'across' },
  battleship: { row: 1, column: 0, direction: 'across' },
  cruiser: { row: 2, column: 0, direction: 'across' },
  submarine: { row: 3, column: 0, direction: 'across' },
  destroyer: { row: 4, column: 0, direction: 'across' },
};
/** The same ships in the first five columns, from the top edge. */
const DOWN = Object.fromEntries(
  Object.keys(FLEET).map((ship, column) => [ship, { row: 0, column, direction: 'down' }]),
) as Fleet;

const start = (config?: unknown) => startGame(battleship, ['a', 'b'], config);
const placed = (config?: unknown) =>
  playTogether(battleship, start(config), { a: { ships: FLEET }, b: { ships: DOWN } });
const fire = (state: BattleshipState, row: number, column: number) =>
  playMove(battleship, state, state.turn, { fire: { row, column } });
const view = (state: BattleshipState, viewer: string | null) => battleship.view!(state, viewer) as BattleshipView;
const errorCode = (input: unknown, state: BattleshipState, player: string) => {
  const result = battleship.parseMove(input, state, player);
  return result.ok ? 'accepted' : (result.code ?? 'invalid');
};

const cellsOfFleet = (fleet: Fleet): Cell[] =>
  (Object.keys(SHIPS) as (keyof Fleet)[]).flatMap((ship) => cellsOf(ship, fleet[ship]));

/** a hits every cell of b's fleet in turn, while b fires along the empty bottom rows. Stops when the game ends. */
function sinkEverything(state: BattleshipState): BattleshipState {
  for (const [i, { row, column }] of cellsOfFleet(DOWN).entries()) {
    state = fire(state, row, column);
    if (!battleship.outcome(state)) state = fire(state, 9 - Math.floor(i / 10), i % 10);
  }
  return state;
}

describe('battleship placement', () => {
  it('validates config', () => {
    assert.deepEqual(unwrap(battleship.parseConfig(undefined)), { turnTimeMs: null });
    for (const bad of [{ size: 9 }, { turnTimeMs: 0 }]) assert.equal(battleship.parseConfig(bad).ok, false);
  });

  it('waits for both players, in either order, without changing phase until both are ready', () => {
    const state = start();
    assert.deepEqual(battleship.activePlayers(state), ['a', 'b']);
    const half = playMove(battleship, state, 'b', { ships: DOWN });
    assert.deepEqual(battleship.activePlayers(half), ['a']);
    assert.equal(battleship.phase!(half), battleship.phase!(state));
    const both = playMove(battleship, half, 'a', { ships: FLEET });
    assert.deepEqual(battleship.activePlayers(both), ['a']); // a fires first, whoever placed first
    assert.notEqual(battleship.phase!(both), battleship.phase!(state));
    assert.deepEqual(view(both, null).placed, ['a', 'b']); // nor does it say who placed first
  });

  it('is final, and nobody can fire until both are ready', () => {
    const half = playMove(battleship, start(), 'a', { ships: FLEET });
    assert.equal(errorCode({ ships: DOWN }, half, 'a'), 'NOT_YOUR_TURN');
    assert.equal(errorCode({ fire: { row: 0, column: 0 } }, half, 'a'), 'NOT_YOUR_TURN');
    assert.equal(errorCode({ fire: { row: 0, column: 0 } }, half, 'b'), 'invalid');
  });

  it('accepts ships right up to the edges, and keeps only the fields it needs', () => {
    const carrier = { row: 5, column: 9, direction: 'down', extra: 1 };
    const move = unwrap(battleship.parseMove({ ships: { ...FLEET, carrier, raft: 1 } }, start(), 'a'));
    assert.deepEqual(move, { ships: { ...FLEET, carrier: { row: 5, column: 9, direction: 'down' } } });
  });

  it('says where a ship can go, ignoring where it is now', () => {
    const fleet = { destroyer: { row: 0, column: 0, direction: 'across' } } as const;
    assert.ok(!canPlace(fleet, 'carrier', { row: 0, column: 1, direction: 'down' }), 'overlaps');
    assert.ok(canPlace(fleet, 'carrier', { row: 0, column: 2, direction: 'down' }));
    assert.ok(!canPlace(fleet, 'carrier', { row: 6, column: 5, direction: 'down' }), 'off the board');
    assert.ok(canPlace(fleet, 'destroyer', { row: 0, column: 1, direction: 'across' }), 'it can move');
  });

  it('rejects fleets that are malformed, incomplete, off the board or overlapping', () => {
    const { destroyer: _, ...incomplete } = FLEET;
    const withCarrier = (carrier: unknown) => ({ ships: { ...FLEET, carrier } });
    for (const bad of [
      null,
      {},
      { ships: null },
      { ships: incomplete },
      withCarrier({ row: 0, column: 0 }),
      withCarrier({ row: 5, column: 9, direction: 'up' }),
      withCarrier({ row: -1, column: 0, direction: 'across' }),
      withCarrier({ row: 0, column: '0', direction: 'across' }),
      withCarrier({ row: 9, column: 6, direction: 'across' }),
      withCarrier({ row: 6, column: 9, direction: 'down' }),
      withCarrier({ row: 0, column: 3, direction: 'down' }), // crosses the battleship
    ]) {
      assert.equal(errorCode(bad, start(), 'a'), 'invalid', JSON.stringify(bad));
    }
  });
});

describe('battleship firing', () => {
  it('alternates turns, hit or miss, with a new phase for each shot', () => {
    const state = placed();
    const hit = fire(state, 0, 0);
    assert.deepEqual(battleship.activePlayers(hit), ['b']);
    const miss = fire(hit, 9, 9);
    assert.deepEqual(battleship.activePlayers(miss), ['a']);
    assert.equal(new Set([state, hit, miss].map((s) => battleship.phase!(s))).size, 3);
  });

  it('rejects malformed shots, repeated shots, late ships and shots out of turn', () => {
    const state = fire(fire(placed(), 0, 0), 5, 5);
    for (const bad of [
      null,
      {},
      { fire: 3 },
      { fire: { row: 10, column: 0 } },
      { fire: { row: 0, column: 10 } },
      { fire: { row: 0 } },
      { ships: DOWN },
    ]) {
      assert.equal(errorCode(bad, state, 'a'), 'invalid', JSON.stringify(bad));
    }
    assert.equal(errorCode({ fire: { row: 0, column: 0 } }, state, 'a'), 'invalid');
    assert.equal(errorCode({ fire: { row: 5, column: 5 } }, state, 'a'), 'accepted'); // only b has fired there
    assert.equal(errorCode({ fire: { row: 1, column: 1 } }, state, 'b'), 'NOT_YOUR_TURN');
  });

  it('keeps only the row and column of a shot', () => {
    const move = battleship.parseMove({ fire: { row: 0, column: 0, extra: 1 }, extra: 1 }, placed(), 'a');
    assert.deepEqual(unwrap(move), { fire: { row: 0, column: 0 } });
  });

  it('says which ship was sunk, but only once all of it is hit', () => {
    let state = fire(fire(placed(), 0, 4), 9, 9); // b's destroyer is in column 4
    assert.deepEqual(view(state, 'a').sunk, { a: [], b: [] });
    state = fire(state, 1, 4);
    assert.deepEqual(view(state, 'a').sunk, { a: [], b: ['destroyer'] });
  });

  it('is won by sinking every ship', () => {
    const state = sinkEverything(placed({ turnTimeMs: 1000 }));
    assert.equal(state.shots.a!.length, 17);
    assert.deepEqual(battleship.outcome(state), { winners: ['a'] });
    assert.deepEqual(battleship.activePlayers(state), []);
    assert.equal(battleship.deadline!(state), null);
  });
});

describe('battleship time limits', () => {
  it('gives both players one time limit to place their ships, then one for each shot', () => {
    let state = start({ turnTimeMs: 1000 });
    assert.equal(battleship.deadline!(state), 1000);
    state = playMove(battleship, state, 'a', { ships: FLEET }, 400);
    assert.equal(battleship.deadline!(state), 1000);
    state = playMove(battleship, state, 'b', { ships: DOWN }, 600);
    assert.equal(battleship.deadline!(state), 1600);
    state = playMove(battleship, state, 'a', { fire: { row: 0, column: 0 } }, 700);
    assert.equal(battleship.deadline!(state), 1700);
    assert.equal(battleship.deadline!(start()), null);
  });

  it('running out of time loses, or draws if neither player placed their ships', () => {
    const expire = (state: BattleshipState) => {
      const after = battleship.onDeadline!(state, { now: 1000 });
      assert.equal(battleship.deadline!(after), null);
      return battleship.outcome(after);
    };
    const state = start({ turnTimeMs: 1000 });
    assert.deepEqual(expire(state), { draw: true });
    assert.deepEqual(expire(playMove(battleship, state, 'a', { ships: FLEET })), { winners: ['a'] });
    assert.deepEqual(expire(placed({ turnTimeMs: 1000 })), { winners: ['b'] });
  });
});

describe('battleship view', () => {
  it('shows who has placed their ships, but only you see where yours are', () => {
    const half = playMove(battleship, start(), 'a', { ships: FLEET });
    assert.deepEqual(view(half, 'a').fleets, { a: FLEET, b: null });
    for (const viewer of ['b', null]) {
      assert.deepEqual(view(half, viewer), {
        stage: 'placing',
        order: ['a', 'b'],
        placed: ['a'],
        fleets: { a: null, b: null },
        shots: { a: [], b: [] },
        sunk: { a: [], b: [] },
        turn: null,
        turnTimeMs: null,
        timedOut: [],
      });
    }
  });

  it('shows everyone the shots and whether they hit, and nothing else about the ships', () => {
    const state = fire(fire(placed(), 0, 0), 9, 9);
    const shared = {
      stage: 'firing',
      order: ['a', 'b'],
      placed: ['a', 'b'],
      shots: { a: [{ row: 0, column: 0, hit: true }], b: [{ row: 9, column: 9, hit: false }] },
      sunk: { a: [], b: [] },
      turn: 'a',
      turnTimeMs: null,
      timedOut: [],
    };
    assert.deepEqual(view(state, 'a'), { ...shared, fleets: { a: FLEET, b: null } });
    assert.deepEqual(view(state, 'b'), { ...shared, fleets: { a: null, b: DOWN } });
    assert.deepEqual(view(state, null), { ...shared, fleets: { a: null, b: null } });
  });

  it('reveals both fleets when the game is over, even if one was never placed', () => {
    const won = view(sinkEverything(placed()), null);
    assert.equal(won.stage, 'finished');
    assert.equal(won.turn, null);
    assert.deepEqual(won.fleets, { a: FLEET, b: DOWN });
    const half = playMove(battleship, start({ turnTimeMs: 1 }), 'a', { ships: FLEET });
    const expired = view(battleship.onDeadline!(half, { now: 1 }), null);
    assert.deepEqual(expired.fleets, { a: FLEET, b: null });
    assert.deepEqual(expired.timedOut, ['b']);
  });
});
