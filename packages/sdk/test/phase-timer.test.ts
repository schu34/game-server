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
    const { phase: _, ...noPhase } = { ...spec, activePlayers: () => ['a'] };
    const everyMove = defineGame<State, 'ready', null>(noPhase);
    const state = playMove(everyMove, startGame(everyMove, ['a', 'b']), 'a', 'ready', 30);
    assert.equal(everyMove.deadline!(state), 130);
  });

  it('only allows a phaseTimer if every kind of state has turnEndsAt', () => {
    type Mixed = (TimedState & { kind: 'timed' }) | { kind: 'untimed' };
    // @ts-expect-error: the timer would be called with states it can't set the end of the phase on
    const timer: GameSpec<Mixed, 'go'>['phaseTimer'] = { limitMs: () => 1, onTimeout: (state) => state };
    assert.ok(timer); // the check is the type error above
  });

  it('does not let the game change the clock itself', () => {
    const cheating = defineGame({ ...spec, applyMove: (state) => ok({ ...state, turnEndsAt: 999 }) });
    const state = playMove(cheating, startGame(cheating, ['a', 'b']), 'a', 'ready');
    assert.equal(cheating.deadline!(state), 100);
  });

  it('moves the deadline on even if a timeout changes nothing', () => {
    const waits = defineGame({ ...spec, phaseTimer: { limitMs: () => 100, onTimeout: (state) => state } });
    assert.equal(waits.deadline!(waits.onDeadline!(startGame(waits, ['a', 'b']), { now: 100 })), 200);
  });

  it('gives no limit to a phase that began before the game had a timer', () => {
    const { turnEndsAt: _, ...saved } = startGame(game, ['a', 'b']);
    assert.equal(game.deadline!(saved as State), null);
    let state = playMove(game, saved as State, 'a', 'ready', 10);
    assert.equal(game.deadline!(state), null);
    state = playMove(game, state, 'b', 'ready', 20);
    assert.equal(game.deadline!(state), 120);
  });

  it('refuses a deadline as well, and adds none without a timer', () => {
    const timer = { deadline: () => null, onDeadline: (state: State) => state };
    const { onDeadline } = timer;
    assert.throws(() => defineGame({ ...spec, ...timer }), /a timer replaces deadline and onDeadline/);
    assert.throws(() => defineGame({ ...spec, onDeadline }), /a timer replaces deadline and onDeadline/);
    const { phaseTimer: _, ...untimed } = spec;
    assert.equal(defineGame<State, 'ready', null>(untimed).deadline, undefined);
  });
});
