import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { defineGame, noConfig, ok, type GameSpec, type PlayerId, type TimedState } from '../src/index.ts';
import { playMove, startGame } from '../src/testing.ts';

type State = TimedState & { ready: PlayerId[]; round: number; missed: PlayerId[][] };

/** Each round waits for a and b to say they're ready. It ends after two rounds. */
const spec: GameSpec<State, 'ready', null> = {
  type: 'ready',
  minPlayers: 2,
  maxPlayers: 2,
  parseConfig: noConfig,
  setup: () => ({ ready: [], round: 1, missed: [], turnEndsAt: null }),
  parseMove: () => ok('ready'),
  applyMove(state, _move, player) {
    const ready = [...state.ready, player];
    return ok(ready.length === 2 ? { ...state, ready: [], round: state.round + 1 } : { ...state, ready });
  },
  activePlayers: (state) => (state.round > 2 ? [] : ['a', 'b'].filter((player) => !state.ready.includes(player))),
  phase: (state) => state.round,
  outcome: (state) => (state.round > 2 ? { draw: true } : null),
  phaseTimer: {
    limitMs: () => 100,
    onTimeout: (state, missing) => ({
      ...state,
      ready: [],
      round: state.round + 1,
      missed: [...state.missed, missing],
    }),
  },
};
const game = defineGame(spec);

describe('defineGame with a phaseTimer', () => {
  it('keeps the clock running until the phase changes, then starts it again', () => {
    let state = startGame(game, ['a', 'b'], undefined, { now: 1000 });
    assert.equal(game.deadline!(state), 1100);
    state = playMove(game, state, 'b', 'ready', 1030);
    assert.equal(game.deadline!(state), 1100);
    state = playMove(game, state, 'a', 'ready', 1050);
    assert.equal(game.deadline!(state), 1150);
  });

  it('tells the game everyone it was still waiting for, and times the next phase', () => {
    let state = startGame(game, ['a', 'b']);
    state = game.onDeadline!(state, { now: 100 });
    assert.deepEqual(state.missed, [['a', 'b']]);
    assert.equal(game.deadline!(state), 200);
    state = game.onDeadline!(playMove(game, state, 'a', 'ready', 150), { now: 200 });
    assert.deepEqual(state.missed, [['a', 'b'], ['b']]);
    assert.equal(game.deadline!(state), null); // the game is over
  });

  it('stops the clock at the end of the game, even if the phase stays the same', () => {
    const endsInPhase = defineGame({ ...spec, phase: () => 1 });
    let state = { ...startGame(endsInPhase, ['a', 'b']), round: 2 };
    state = playMove(endsInPhase, state, 'a', 'ready');
    assert.equal(endsInPhase.deadline!(state), 100);
    assert.equal(endsInPhase.deadline!(playMove(endsInPhase, state, 'b', 'ready')), null);
  });

  it('starts the clock again after every move when there is no phase', () => {
    const { phase: _, ...noPhase } = spec;
    const everyMove = defineGame<State, 'ready', null>(noPhase);
    const state = playMove(everyMove, startGame(everyMove, ['a', 'b']), 'a', 'ready', 30);
    assert.equal(everyMove.deadline!(state), 130);
  });

  it('refuses a deadline as well, and adds none without a timer', () => {
    const timer = { deadline: () => null, onDeadline: (state: State) => state };
    assert.throws(() => defineGame({ ...spec, ...timer }), /either a timer or deadline/);
    const { phaseTimer: _, ...untimed } = spec;
    assert.equal(defineGame<State, 'ready', null>(untimed).deadline, undefined);
  });
});
