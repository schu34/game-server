import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { defineGame, noConfig, ok, type GameSpec, type PlayerId } from '../src/index.ts';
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
});
