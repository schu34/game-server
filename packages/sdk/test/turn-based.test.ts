import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { defineTurnBasedGame, err, noConfig, notYourTurn, ok, type PlayerId } from '../src/index.ts';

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
