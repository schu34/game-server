import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { notYourTurn } from '@gs/sdk';
import { playMove, startGame, unwrap } from '@gs/sdk/testing';
import { connectFour, ROWS, winningDisc, type ConnectFourState, type Disc } from '../src/index.ts';

const start = () => startGame(connectFour, ['a', 'b']);

/** Drop discs into these columns, taking turns. */
function play(columns: number[], state = start()): ConnectFourState {
  for (const column of columns) state = playMove(connectFour, state, state.turn, { column });
  return state;
}

/** Columns from a picture of the board: `r` and `y` are discs, `.` is empty. The last row is the bottom one. */
function board(...rows: string[]): Disc[][] {
  return Array.from({ length: 7 }, (_, x) =>
    rows
      .map((row) => row[x])
      .reverse()
      .filter((cell) => cell !== '.')
      .map((cell) => (cell === 'r' ? 'red' : 'yellow')),
  );
}

describe('connect 4 rules', () => {
  it('starts with an empty board and the first player to move', () => {
    const state = start();
    assert.deepEqual(state.columns, [[], [], [], [], [], [], []]);
    assert.deepEqual(state.discs, { a: 'red', b: 'yellow' });
    assert.deepEqual(connectFour.activePlayers(state), ['a']);
    assert.equal(connectFour.outcome(state), null);
  });

  it('validates config', () => {
    assert.deepEqual(unwrap(connectFour.parseConfig(undefined)), { turnTimeMs: null });
    for (const bad of [{ columns: 9 }, { turnTimeMs: 0 }, { turnTimeMs: '10' }]) {
      assert.equal(connectFour.parseConfig(bad).ok, false, JSON.stringify(bad));
    }
  });

  it('has no time limit unless configured', () => {
    assert.equal(connectFour.deadline!(start()), null);
  });

  it('a player who runs out of time loses', () => {
    let state = startGame(connectFour, ['a', 'b'], { turnTimeMs: 1000 });
    assert.deepEqual(connectFour.outcome(connectFour.onDeadline!(state, { now: 1000 })), { winners: ['b'] });
    state = playMove(connectFour, state, 'a', { column: 3 }, 400);
    assert.equal(connectFour.deadline!(state), 1400);
    state = connectFour.onDeadline!(state, { now: 1400 });
    assert.deepEqual(connectFour.outcome(state), { winners: ['a'] });
    assert.deepEqual(connectFour.activePlayers(state), []);
    assert.equal(connectFour.deadline!(state), null);
  });

  it('stacks discs in a column, alternates turns and leaves the previous state alone', () => {
    const before = play([3]);
    const after = play([3], before);
    assert.deepEqual(before.columns[3], ['red']);
    assert.deepEqual(after.columns[3], ['red', 'yellow']);
    assert.deepEqual(connectFour.activePlayers(before), ['b']);
    assert.deepEqual(connectFour.activePlayers(after), ['a']);
    assert.equal(start().lastMove, null);
    assert.deepEqual(play([5], after).lastMove, { column: 5 });
  });

  it('rejects malformed moves, and keeps only the column', () => {
    const state = start();
    for (const bad of [null, undefined, 3, {}, { column: -1 }, { column: 7 }, { column: 1.5 }, { column: '3' }]) {
      assert.equal(connectFour.parseMove(bad, state, 'a').ok, false, JSON.stringify(bad));
    }
    assert.deepEqual(unwrap(connectFour.parseMove({ column: 6, extra: 1 }, state, 'a')), { column: 6 });
  });

  it('rejects a full column', () => {
    const state = play(Array<number>(ROWS).fill(0));
    assert.deepEqual(connectFour.parseMove({ column: 0 }, state, 'a'), { ok: false, error: 'Column 0 is full' });
    assert.ok(connectFour.parseMove({ column: 1 }, state, 'a').ok);
  });

  it('lists the columns with room for the player whose turn it is', () => {
    const columns = (state: ConnectFourState, player: string) =>
      connectFour.legalMoves!(state, player).map((move) => (move as { column: number }).column);
    assert.deepEqual(columns(start(), 'a'), [0, 1, 2, 3, 4, 5, 6]);
    assert.deepEqual(columns(start(), 'b'), []);
    assert.deepEqual(columns(play(Array<number>(ROWS).fill(3)), 'a'), [0, 1, 2, 4, 5, 6]);
  });

  it('rejects a move out of turn', () => {
    assert.deepEqual(connectFour.parseMove({ column: 0 }, start(), 'b'), notYourTurn());
  });

  it('finds four in a row in every direction, up to the edges', () => {
    assert.equal(winningDisc(board('...rrrr')), 'red');
    assert.equal(winningDisc(board('......y', '......y', '......y', '......y', '......r', '......r')), 'yellow');
    assert.equal(winningDisc(board('......r', '.....ry', '....ryy', '...ryyy')), 'red');
    assert.equal(winningDisc(board('y......', 'ry.....', 'rry....', 'rrry...')), 'yellow');
  });

  it('does not count three in a row, a broken line, or one that wraps round the board', () => {
    assert.equal(winningDisc(board('rrr.rrr')), null);
    assert.equal(winningDisc(board('rrryrrr')), null);
    assert.equal(winningDisc(board('rr.....', 'yy...rr')), null);
  });

  it('ends the game with the first four in a row', () => {
    const before = play([0, 1, 0, 1, 0, 1]);
    assert.equal(connectFour.outcome(before), null);
    const won = play([0], before);
    assert.deepEqual(connectFour.outcome(won), { winners: ['a'] });
    assert.deepEqual(connectFour.activePlayers(won), []);
    assert.deepEqual(connectFour.outcome(play([2, 1], before)), { winners: ['b'] });
  });

  it('is a draw when the board fills up without a winner', () => {
    const full = board('yyryyry', 'rryrryr', 'yyryyry', 'rryrryr', 'yyryyry', 'rryrryr');
    const almost = { ...start(), columns: full.with(6, full[6]!.slice(0, -1)), turn: 'b' };
    assert.equal(connectFour.outcome(almost), null);
    const state = play([6], almost);
    assert.deepEqual(connectFour.outcome(state), { draw: true });
    assert.deepEqual(connectFour.activePlayers(state), []);
  });

  it('a four in a row that fills the board wins', () => {
    const full = board('yyryyyy', 'rryrryr', 'yyryyry', 'rryrryr', 'yyryyry', 'rryrryr');
    const almost = { ...start(), columns: full.with(6, full[6]!.slice(0, -1)), turn: 'b' };
    assert.equal(connectFour.outcome(almost), null);
    assert.deepEqual(connectFour.outcome(play([6], almost)), { winners: ['b'] });
  });
});
