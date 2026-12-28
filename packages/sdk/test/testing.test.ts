import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { defineGame, err, noConfig, notYourTurn, ok, type GameSpec, type PlayerId } from '../src/index.ts';
import { playMove, playTogether, startGame } from '../src/testing.ts';

type State = { ready: PlayerId[] };

/** Waits for a and b to say they're ready, in either order. */
const spec: GameSpec<State, 'ready', null> = {
  type: 'ready',
  minPlayers: 2,
  maxPlayers: 2,
  parseConfig: noConfig,
  setup: () => ({ ready: [] }),
  parseMove: () => ok('ready'),
  applyMove: (state, _move, player) => ok({ ready: [...state.ready, player] }),
  activePlayers: (state) => ['a', 'b'].filter((player) => !state.ready.includes(player)),
  outcome: (state) => (state.ready.length === 2 ? { draw: true } : null),
};

describe('playTogether', () => {
  it('plays moves that are all made for the same phase, even if the last one changes it', () => {
    const game = defineGame({ ...spec, phase: (state) => (state.ready.length === 2 ? 2 : 1) });
    const state = playTogether(game, startGame(game, ['a', 'b']), { b: 'ready', a: 'ready' });
    assert.deepEqual(state.ready, ['b', 'a']);
  });

  it('plays every move at the time it is given', () => {
    const times: number[] = [];
    const game = defineGame({
      ...spec,
      phase: () => 1,
      applyMove: (state, move, player, ctx) => (times.push(ctx.now), spec.applyMove(state, move, player, ctx)),
    });
    playTogether(game, startGame(game, ['a', 'b']), { a: 'ready', b: 'ready' }, 50);
    assert.deepEqual(times, [50, 50]);
  });

  it('throws when an earlier move changed the phase', () => {
    const game = defineGame({ ...spec, phase: (state) => state.ready.length });
    const state = startGame(game, ['a', 'b']);
    assert.throws(() => playTogether(game, state, { a: 'ready', b: 'ready' }), /refuse b's move/);
    assert.deepEqual(playTogether(game, state, { a: 'ready' }).ready, ['a']); // one move is always fine
  });

  it('throws when the game has no phase, because then every move changes it', () => {
    const game = defineGame({ ...spec, activePlayers: () => ['a'] });
    const state = startGame(game, ['a', 'b']);
    assert.throws(() => playTogether(game, state, { a: 'ready', b: 'ready' }), /refuse b's move/);
  });
});

describe('a finished game', () => {
  const first: GameSpec<State, 'ready', null> = {
    ...spec,
    phase: () => 1,
    activePlayers: () => ['a', 'b'],
    outcome: (state) => (state.ready.length > 0 ? { winners: [state.ready[0]!] } : null),
  };

  it('takes no more moves, even in the same phase', () => {
    const game = defineGame(first);
    const state = startGame(game, ['a', 'b']);
    assert.throws(() => playTogether(game, state, { a: 'ready', b: 'ready' }), /refuse b's move: the game is over/);
  });

  it('may still name active players, because the server no longer asks', () => {
    const { phase: _, ...noPhase } = first;
    const game = defineGame<State, 'ready', null>({
      ...noPhase,
      activePlayers: (state) => (state.ready.length > 0 ? ['a', 'b'] : ['a']),
    });
    assert.deepEqual(playMove(game, startGame(game, ['a', 'b']), 'a', 'ready').ready, ['a']);
  });
});

describe('startGame and playMove', () => {
  it('throw when several players can act at once but the game has no phase', () => {
    assert.throws(
      () => startGame(defineGame(spec), ['a', 'b']),
      /waiting for a and b at once, so it must define phase/,
    );
    const later = defineGame<State, 'ready', null>({
      ...spec,
      activePlayers: (state) => (state.ready.length === 0 ? ['a'] : ['a', 'b']),
    });
    const state = startGame(later, ['a', 'b']);
    assert.throws(() => playMove(later, state, 'a', 'ready'), /must define phase/);
  });

  /** Only ever waits for a, and only a may move. */
  const onlyForA: GameSpec<State, 'ready', null> = {
    ...spec,
    activePlayers: () => ['a'],
    parseMove: (input, _state, player) =>
      player !== 'a' ? notYourTurn() : input === 'ready' ? ok('ready') : err('not ready'),
    legalMoves: (_state, player) => (player === 'a' ? ['ready'] : []),
  };

  it('throw when legalMoves lists a move that parseMove refuses, or nothing for a player the game is waiting for', () => {
    const listing = (moves: string[]) =>
      defineGame<State, 'ready', null>({ ...onlyForA, legalMoves: (_state, player) => (player === 'a' ? moves : []) });
    assert.throws(
      () => startGame(listing(['ready', 'steady']), ['a', 'b']),
      /lists "steady" for a, but parseMove says: not ready/,
    );
    assert.throws(() => startGame(listing([]), ['a', 'b']), /waiting for a, who has no legal move/);
    assert.deepEqual(startGame(onlyForA, ['a', 'b']), { ready: [] });
  });

  it('throw when legalMoves offers a move to a player who cannot make it now', () => {
    const forgetful = defineGame<State, 'ready', null>({ ...onlyForA, legalMoves: () => ['ready'] });
    assert.throws(
      () => startGame(forgetful, ['a', 'b']),
      /lists "ready" for b, but parseMove says: It is not your turn/,
    );
  });

  it('do not ask for legal moves once the game is over', () => {
    const over = defineGame<State, 'ready', null>({
      ...onlyForA,
      outcome: (state) => (state.ready.length > 0 ? { draw: true } : null),
      legalMoves: (state, player) => (player === 'a' && state.ready.length === 0 ? ['ready'] : []),
    });
    assert.deepEqual(playMove(over, startGame(over, ['a', 'b']), 'a', 'ready').ready, ['a']);
  });
});
