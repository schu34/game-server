import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { notYourTurn } from '@gs/sdk';
import { playMove, startGame } from '@gs/sdk/testing';
import { ticTacToe, type TicTacToeState } from '#src/index.ts';

const setup = (playerTimeMs: number | null = null, now = 0) =>
  startGame(ticTacToe, ['p1', 'p2'], { playerTimeMs }, { now });

function play(cells: number[]): TicTacToeState {
  let state = setup();
  for (const cell of cells) state = playMove(ticTacToe, state, state.turn, { cell });
  return state;
}

describe('tic-tac-toe rules', () => {
  it('starts with an empty board and p1 (X) to move', () => {
    const state = setup();
    assert.deepEqual(state.board, Array(9).fill(null));
    assert.deepEqual(state.marks, { p1: 'X', p2: 'O' });
    assert.deepEqual(ticTacToe.activePlayers(state), ['p1']);
    assert.equal(ticTacToe.outcome(state), null);
  });

  it('alternates turns and does not mutate the previous state', () => {
    const before = setup();
    const after = playMove(ticTacToe, before, 'p1', { cell: 4 });
    assert.equal(before.board[4], null);
    assert.equal(after.board[4], 'X');
    assert.deepEqual(ticTacToe.activePlayers(after), ['p2']);
  });

  it('rejects malformed moves and taken cells', () => {
    const state = play([4]);
    for (const bad of [null, {}, { cell: -1 }, { cell: 9 }, { cell: 1.5 }, { cell: '3' }, 3]) {
      assert.equal(ticTacToe.parseMove(bad, state, 'p2').ok, false, `accepted ${JSON.stringify(bad)}`);
    }
    const taken = ticTacToe.parseMove({ cell: 4 }, state, 'p2');
    assert.deepEqual(taken, { ok: false, error: 'Cell 4 is already taken' });
  });

  it('rejects a move out of turn', () => {
    assert.deepEqual(ticTacToe.parseMove({ cell: 0 }, play([4]), 'p1'), notYourTurn());
  });

  it('lists the empty cells for the player whose turn it is, and resigning for both', () => {
    const state = play([4, 0, 8]);
    const cells = [1, 2, 3, 5, 6, 7].map((cell) => ({ cell }));
    assert.deepEqual(ticTacToe.legalMoves!(state, 'p2'), [...cells, { resign: true }]);
    assert.deepEqual(ticTacToe.legalMoves!(state, 'p1'), [{ resign: true }]);
  });

  it('lets either player resign, whoever has the turn', () => {
    const state = play([4]); // p2's turn
    for (const [player, winner] of [
      ['p1', 'p2'],
      ['p2', 'p1'],
    ] as const) {
      const over = playMove(ticTacToe, state, player, { resign: true });
      assert.deepEqual(ticTacToe.outcome(over), { winners: [winner] });
      assert.deepEqual(over.forfeit, { player, reason: 'resigned' });
      assert.deepEqual(over.board, state.board);
      assert.deepEqual(ticTacToe.activePlayers(over), []);
    }
    assert.equal(ticTacToe.parseMove({ resign: false }, state, 'p2').ok, false);
    assert.deepEqual(ticTacToe.parseMove({ resign: false }, state, 'p1'), notYourTurn());
  });

  it('has a phase that only changes with the turn', () => {
    assert.deepEqual(
      [[], [4], [4, 0]].map((cells) => ticTacToe.phase!(play(cells))),
      [0, 1, 2],
    );
  });

  it('has no time limit unless configured', () => {
    assert.deepEqual(ticTacToe.parseConfig(undefined), { ok: true, value: { playerTimeMs: null } });
    assert.deepEqual(ticTacToe.parseConfig({ playerTimeMs: 10_000 }), { ok: true, value: { playerTimeMs: 10_000 } });
    for (const playerTimeMs of [0, -1, 1.5, '10', 1e300]) {
      assert.equal(ticTacToe.parseConfig({ playerTimeMs }).ok, false, `accepted ${playerTimeMs}`);
    }
    assert.equal(ticTacToe.parseConfig({ turnTimeMs: 5 }).ok, false); // not an option
    const state = play([0, 1]);
    assert.equal(ticTacToe.deadline!(state), null);
    assert.equal(state.timeLeftMs, null);
  });

  it("takes each turn off that player's own time", () => {
    let state = setup(10_000, 5_000);
    assert.equal(ticTacToe.deadline!(state), 15_000);
    state = playMove(ticTacToe, state, 'p1', { cell: 4 }, 12_000); // took 7 s
    assert.deepEqual(state.timeLeftMs, { p1: 3_000, p2: 10_000 });
    assert.equal(ticTacToe.deadline!(state), 22_000);
    state = playMove(ticTacToe, state, 'p2', { cell: 0 }, 13_000); // took 1 s
    assert.deepEqual(state.timeLeftMs, { p1: 3_000, p2: 9_000 });
    assert.equal(ticTacToe.deadline!(state), 16_000);
  });

  it('stops the clock when a player resigns, and takes the time off whoever had the turn', () => {
    const state = playMove(ticTacToe, setup(10_000), 'p1', { cell: 4 }, 1_000);
    const over = playMove(ticTacToe, state, 'p1', { resign: true }, 3_000);
    assert.deepEqual(over.timeLeftMs, { p1: 9_000, p2: 8_000 });
    assert.equal(ticTacToe.deadline!(over), null);
  });

  it('a player who runs out of time loses', () => {
    const state = playMove(ticTacToe, setup(10_000), 'p1', { cell: 4 }, 1_000);
    const expired = ticTacToe.onDeadline!(state, { now: 11_500 }); // a little late
    assert.deepEqual(ticTacToe.outcome(expired), { winners: ['p1'] });
    assert.deepEqual(ticTacToe.activePlayers(expired), []);
    assert.deepEqual(expired.forfeit, { player: 'p2', reason: 'timedOut' });
    assert.deepEqual(expired.timeLeftMs, { p1: 9_000, p2: 0 });
    assert.equal(ticTacToe.deadline!(expired), null);
    assert.equal(state.forfeit, null); // the previous state is left alone
  });

  it('detects a row win', () => {
    const state = play([0, 3, 1, 4, 2]); // X: 0,1,2
    assert.deepEqual(ticTacToe.outcome(state), { winners: ['p1'] });
    assert.deepEqual(ticTacToe.activePlayers(state), []);
  });

  it('detects a diagonal win for O', () => {
    const state = play([0, 2, 1, 4, 8, 6]); // O: 2,4,6
    assert.deepEqual(ticTacToe.outcome(state), { winners: ['p2'] });
  });

  it('detects a draw', () => {
    // X O X / X O O / O X X
    const state = play([0, 1, 2, 4, 3, 5, 7, 6, 8]);
    assert.deepEqual(ticTacToe.outcome(state), { draw: true });
  });

  it('state is JSON round-trippable', () => {
    const state = play([0, 4, 8]);
    assert.deepEqual(JSON.parse(JSON.stringify(state)), state);
  });
});
