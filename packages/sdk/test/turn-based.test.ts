import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  defineTurnBasedGame,
  err,
  nextPlayer,
  noConfig,
  notYourTurn,
  ok,
  type PlayerId,
  type TimedState,
  type TurnBasedGameDefinition,
} from '#src/index.ts';
import { playMove, startGame } from '#src/testing.ts';

type State = { turn: PlayerId | null; over: boolean };

const game = defineTurnBasedGame<State, 'go'>({
  type: 'turns',
  minPlayers: 2,
  maxPlayers: 2,
  parseConfig: noConfig,
  setup: ({ players }) => ({ turn: players[0]!, over: false }),
  turn: (state) => state.turn,
  parseMove: (input) => (input === 'go' ? ok('go') : err('Move must be "go"')),
  applyMove: (state) => ok(state),
  outcome: (state) => (state.over ? { draw: true } : null),
});

describe('defineTurnBasedGame', () => {
  it("only lets the player whose turn it is move, and passes on the game's own errors", () => {
    const state = { turn: 'b', over: false };
    assert.deepEqual(game.activePlayers(state), ['b']);
    assert.deepEqual(game.parseMove('go', state, 'b'), ok('go'));
    assert.deepEqual(game.parseMove('stop', state, 'b'), err('Move must be "go"'));
    assert.deepEqual(game.parseMove('go', state, 'a'), notYourTurn());
  });

  it('lists legal moves only for the player whose turn it is, and only if the game does', () => {
    assert.equal(game.legalMoves, undefined);
    const listing = defineTurnBasedGame<State, 'go'>({
      ...game,
      turn: (state) => state.turn,
      legalMoves: () => ['go'],
    });
    assert.deepEqual(listing.legalMoves!({ turn: 'b', over: false }, 'b'), ['go']);
    assert.deepEqual(listing.legalMoves!({ turn: 'b', over: false }, 'a'), []);
    assert.deepEqual(listing.legalMoves!({ turn: 'b', over: true }, 'b'), []);
  });

  it("is waiting for nobody once the game is over, or when it is nobody's turn", () => {
    for (const state of [
      { turn: 'a', over: true },
      { turn: null, over: false },
    ]) {
      assert.deepEqual(game.activePlayers(state), []);
      assert.deepEqual(game.parseMove('go', state, 'a'), notYourTurn());
    }
  });
});

describe('defineTurnBasedGame with moves out of turn', () => {
  type Talk = TimedState & { turn: PlayerId; turns: number; offers: number };
  /** Anyone can 'offer' at any time, but only once. */
  const talking = defineTurnBasedGame<Talk, 'go' | 'offer'>({
    type: 'talking',
    minPlayers: 2,
    maxPlayers: 2,
    parseConfig: noConfig,
    setup: () => ({ turn: 'a', turns: 0, offers: 0, turnEndsAt: null }),
    turn: (state) => state.turn,
    outOfTurn: (move) => move === 'offer',
    phase: (state) => state.turns,
    parseMove(input, state) {
      if (input === 'offer') return state.offers === 0 ? ok(input) : err('Only once');
      return input === 'go' ? ok(input) : err('Move must be "go" or "offer"');
    },
    legalMoves: () => ['go'],
    applyMove: (state, move) =>
      ok(
        move === 'offer'
          ? { ...state, offers: state.offers + 1 }
          : { ...state, turns: state.turns + 1, turn: state.turn === 'a' ? 'b' : 'a' },
      ),
    outcome: () => null,
    turnTimer: { limitMs: () => 100, onTimeout: (state) => state },
  });

  it('accepts those from anyone, if the game does, and other moves only in turn', () => {
    const state = startGame(talking, ['a', 'b']);
    for (const player of ['a', 'b']) {
      assert.deepEqual(talking.parseMove('offer', state, player), ok('offer'));
      assert.deepEqual(talking.parseMove('offer', { ...state, offers: 1 }, player), err('Only once'));
    }
    assert.deepEqual(talking.parseMove('go', state, 'b'), notYourTurn());
    assert.deepEqual(talking.activePlayers(state), ['a']);
    assert.deepEqual(talking.legalMoves!(state, 'b'), []);
  });

  it("with a phase, they don't disturb the player whose turn it is", () => {
    const state = startGame(talking, ['a', 'b']);
    const offered = playMove(talking, state, 'b', 'offer', 40);
    assert.equal(talking.phase!(offered), talking.phase!(state));
    assert.equal(talking.deadline!(offered), 100);
    const moved = playMove(talking, offered, 'a', 'go', 60);
    assert.notEqual(talking.phase!(moved), talking.phase!(offered));
    assert.equal(talking.deadline!(moved), 160);
  });
});

type TimedGame = TimedState & { turn: PlayerId; moves: number; skipped: PlayerId[] };

/** Players a and b alternate, except that 'again' keeps the turn. It ends after three moves or skipped turns. */
const timedGame = (limitMs: (state: TimedGame) => number | null) => {
  const other = (player: PlayerId) => (player === 'a' ? 'b' : 'a');
  return defineTurnBasedGame<TimedGame, 'go' | 'again'>({
    type: 'timed-turns',
    minPlayers: 2,
    maxPlayers: 2,
    parseConfig: noConfig,
    setup: () => ({ turn: 'a', moves: 0, skipped: [], turnEndsAt: null }),
    turn: (state) => state.turn,
    parseMove: (input) => (input === 'go' || input === 'again' ? ok(input) : err('Move must be "go" or "again"')),
    applyMove: (state, move, player) =>
      state.moves === 1 && move === 'again'
        ? err('not twice')
        : ok({ ...state, moves: state.moves + 1, turn: move === 'go' ? other(player) : player }),
    outcome: (state) => (state.moves + state.skipped.length >= 3 ? { draw: true } : null),
    turnTimer: {
      limitMs,
      onTimeout: (state, player) => ({ ...state, turn: other(player), skipped: [...state.skipped, player] }),
    },
  });
};

describe('defineTurnBasedGame with a turnTimer', () => {
  it('gives every move the full time, even one that keeps the turn', () => {
    const timed = timedGame(() => 100);
    let state = startGame(timed, ['a', 'b'], undefined, { now: 1000 });
    assert.equal(timed.deadline!(state), 1100);
    state = playMove(timed, state, 'a', 'again', 1050);
    assert.equal(timed.deadline!(state), 1150);
    state = playMove(timed, state, 'a', 'go', 1060);
    assert.equal(timed.deadline!(state), 1160);
  });

  it('tells the game who ran out of time, then times the next turn from when that was handled', () => {
    const timed = timedGame(() => 100);
    let state = startGame(timed, ['a', 'b']);
    state = timed.onDeadline!(state, { now: 500 }); // late, as after a restart
    assert.deepEqual(state.skipped, ['a']);
    assert.equal(timed.deadline!(state), 600);
    state = timed.onDeadline!(state, { now: 600 });
    assert.deepEqual(state.skipped, ['a', 'b']);
  });

  it('stops the clock when a move or a timeout ends the game', () => {
    const timed = timedGame(() => 100);
    const last = { ...startGame(timed, ['a', 'b']), moves: 2 };
    assert.equal(timed.deadline!(playMove(timed, last, 'a', 'go')), null);
    assert.equal(timed.deadline!(timed.onDeadline!(last, { now: 100 })), null);
  });

  it('asks for the limit each turn, and null means no limit', () => {
    const timed = timedGame((state) => (state.turn === 'a' ? null : 50));
    const state = startGame(timed, ['a', 'b']);
    assert.equal(timed.deadline!(state), null);
    assert.equal(timed.deadline!(playMove(timed, state, 'a', 'go', 10)), 60);
  });

  it("passes on the game's own errors from applyMove", () => {
    const timed = timedGame(() => 100);
    const state = { ...startGame(timed, ['a', 'b']), moves: 1 };
    assert.deepEqual(timed.applyMove(state, 'again', 'a', { now: 0 }), err('not twice'));
  });

  it('refuses a deadline or onDeadline as well as a turnTimer', () => {
    const { deadline: _, onDeadline: __, ...untimed } = timedGame(() => null);
    for (const extra of [{ deadline: () => null }, { onDeadline: (state: TimedGame) => state }]) {
      const define = () =>
        defineTurnBasedGame<TimedGame>({
          ...untimed,
          ...extra,
          turn: (state) => state.turn,
          turnTimer: { limitMs: () => 100, onTimeout: (state) => state },
        });
      assert.throws(define, /timed-turns: a timer replaces deadline and onDeadline/, Object.keys(extra)[0]);
    }
  });

  it('calls the timer as a method, so that it can use `this`', () => {
    const timer = {
      ms: 70,
      limitMs() {
        return this.ms;
      },
      onTimeout: (state: TimedGame) => state,
    };
    const { deadline: _, onDeadline: __, ...untimed } = timedGame(() => null);
    const timed = defineTurnBasedGame<TimedGame>({ ...untimed, turn: (state) => state.turn, turnTimer: timer });
    assert.equal(timed.deadline!(startGame(timed, ['a', 'b'])), 70);
  });

  it('only allows a turnTimer if every kind of state has turnEndsAt', () => {
    type Mixed = (TimedState & { kind: 'timed' }) | { kind: 'untimed' };
    // @ts-expect-error: the timer would be called with states it can't set the end of the turn on
    const timer: TurnBasedGameDefinition<Mixed, 'go'>['turnTimer'] = { limitMs: () => 1, onTimeout: (state) => state };
    assert.ok(timer); // the check is the type error above
  });

  it('has no deadline without a turnTimer', () => {
    assert.equal(game.deadline, undefined);
    assert.equal(game.onDeadline, undefined);
  });
});

describe('nextPlayer', () => {
  const order = ['a', 'b', 'c', 'd'];

  it('goes round the table and back to the start', () => {
    assert.equal(nextPlayer(order, 'a'), 'b');
    assert.equal(nextPlayer(order, 'd'), 'a');
  });

  it("skips players who can't play, whether or not the player before them can", () => {
    assert.equal(
      nextPlayer(order, 'a', (p) => p === 'a' || p === 'd'),
      'd',
    );
    assert.equal(
      nextPlayer(order, 'c', (p) => p === 'b'),
      'b',
    );
  });

  it('gives the turn back to a player when nobody else can play', () => {
    assert.equal(
      nextPlayer(order, 'b', (p) => p === 'b'),
      'b',
    );
    assert.equal(nextPlayer(['a'], 'a'), 'a');
  });

  it('throws if nobody can play, or the player is not in the order', () => {
    assert.throws(() => nextPlayer(order, 'a', () => false), /No player can take the next turn/);
    assert.throws(() => nextPlayer(order, 'z'), /not in the turn order/);
  });
});
